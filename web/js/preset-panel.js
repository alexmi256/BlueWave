/**
 * Preset library & autoplay DOM component (issue W7b / #26).
 *
 * Renders the pure view model from preset-library.js, validates the name with
 * the shared protocol helper, asks for explicit confirmation before load,
 * delete or autoplay changes, and delegates every device command to app.js
 * callbacks. It never edits the list optimistically and never uses browser
 * storage.
 */

import { describeError } from './errors.js';
import {
  buildPresetLibraryViewModel,
  evaluatePresetSave,
  validatePresetNameInput,
} from './preset-library.js';

function byId(doc, id) {
  return typeof doc.getElementById === 'function' ? doc.getElementById(id) : null;
}

function setText(el, text) {
  if (el) el.textContent = text;
}

function setDisabled(el, disabled) {
  if (el) el.disabled = Boolean(disabled);
}

function setHidden(el, hidden) {
  if (el) el.hidden = Boolean(hidden);
}

function setDataState(el, value) {
  if (!el) return;
  if (el.dataset && typeof el.dataset === 'object') el.dataset.state = value;
  if (typeof el.setAttribute === 'function') el.setAttribute('data-state', value);
}

function setClass(el, className) {
  if (!el) return;
  el.className = className;
  if (typeof el.setAttribute === 'function') el.setAttribute('class', className);
}

function makeElement(doc, tag, attrs = {}, text = '') {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') setClass(node, value);
    else if (typeof node.setAttribute === 'function') node.setAttribute(key, String(value));
  }
  if (text) node.textContent = text;
  return node;
}

export function buildLoadConfirmation(view, name) {
  const count = Number.isInteger(view.activeStepCount) ? view.activeStepCount : 0;
  const message =
    `Load preset “${name}” as the device's active sequence? This replaces the device’s committed active sequence ` +
    `(currently ${count} step(s)) and clears the device staging buffer. It does not start playback and live output/mode is unchanged.`;
  const warning = view.editorDirty
    ? 'The local sequence editor has unsaved edits. LOAD_PRESET replaces the device’s committed active sequence only; the local editor steps are kept and remain unsaved.'
    : '';
  return {
    kind: 'load',
    heading: `Load preset “${name}”?`,
    message,
    warning,
    confirmLabel: `Load “${name}”`,
    cancelLabel: 'Cancel',
  };
}

export function buildDeleteConfirmation(view, name) {
  const item = Array.isArray(view.items)
    ? view.items.find((entry) => entry.name === name)
    : null;
  const isAutoplay = Boolean(
    view.autoplayEnabled && view.autoplayName === name && (!item || item.isAutoplay),
  );
  const warning = isAutoplay
    ? `Preset “${name}” is the current autoplay preset; deleting it automatically disables autoplay, so the next power-up will boot silent instead of starting “${name}”.`
    : '';
  return {
    kind: 'delete',
    heading: `Delete preset “${name}”?`,
    message: `Delete preset “${name}” from the device's NVS storage? This cannot be undone. A playing sequence is not affected.`,
    warning,
    confirmLabel: `Delete “${name}”`,
    cancelLabel: 'Cancel',
  };
}

export function buildAutoplayConfirmation(view, name, enable) {
  if (enable) {
    const currentName = view.autoplayEnabled ? view.autoplayName : '';
    let warning =
      `Autoplay warning: preset “${name}” at power-up will start playing automatically with no web app or Bluetooth connection. Make sure the plate is clear and the setup is safe.`;
    if (currentName && currentName !== name) {
      warning += ` This replaces the current autoplay preset “${currentName}”.`;
    }
    return {
      kind: 'autoplay',
      heading: `Enable autoplay for “${name}”?`,
      message: `Enable autoplay for preset “${name}” on the device? The setting is stored in NVS only after the device acknowledges it.`,
      warning,
      confirmLabel: `Enable autoplay for “${name}”`,
      cancelLabel: 'Cancel',
    };
  }
  const named = name || view.autoplayName || 'the current preset';
  return {
    kind: 'autoplay',
    heading: `Disable autoplay for “${named}”?`,
    message: `Disable autoplay on the device${view.autoplayName ? ` (currently “${view.autoplayName}”)` : ''}? The change is stored in NVS after the device acknowledges it.`,
    warning: `After the next power-up the device will stop starting preset “${named}” at boot and will stay silent until commanded.`,
    confirmLabel: 'Disable autoplay',
    cancelLabel: 'Cancel',
  };
}

/**
 * Mount the preset card onto the page. Returns null when the page document
 * has no preset card elements (older test doubles).
 */
export function mountPresetPanel({
  doc,
  store,
  onSave = null,
  onLoad = null,
  onDelete = null,
  onSetAutoplay = null,
  onRefresh = null,
  isEditorDirty = null,
}) {
  const list = byId(doc, 'preset-list');
  const nameInput = byId(doc, 'preset-name-input');
  const saveButton = byId(doc, 'preset-save-button');
  if (!list || !nameInput || !saveButton) return null;
  if (typeof doc.createElement !== 'function') return null;

  const els = {
    list,
    nameInput,
    saveButton,
    summary: byId(doc, 'preset-status-summary'),
    autoplayWarning: byId(doc, 'preset-autoplay-warning'),
    autoplayDisable: byId(doc, 'preset-autoplay-disable-button'),
    deviceError: byId(doc, 'preset-device-error'),
    message: byId(doc, 'preset-library-message'),
    error: byId(doc, 'preset-library-error'),
    nameHint: byId(doc, 'preset-name-hint'),
    saveWarning: byId(doc, 'preset-save-warning'),
    refresh: byId(doc, 'preset-refresh-button'),
    empty: byId(doc, 'preset-empty'),
    dialog: byId(doc, 'preset-confirm-dialog'),
    dialogTitle: byId(doc, 'preset-confirm-title'),
    dialogText: byId(doc, 'preset-confirm-text'),
    dialogWarning: byId(doc, 'preset-confirm-warning'),
    dialogOk: byId(doc, 'preset-confirm-ok'),
    dialogCancel: byId(doc, 'preset-confirm-cancel'),
  };

  let draftName = '';
  let pendingConfirm = null;
  let dialogOpen = false;
  let lastListSignature = null;
  let itemButtons = [];
  let disposed = false;

  function currentView() {
    const dirty =
      typeof isEditorDirty === 'function' ? isEditorDirty() === true : false;
    return buildPresetLibraryViewModel(store.getState(), { editorDirty: dirty });
  }

  function invokeSafely(fn, args) {
    if (typeof fn !== 'function') return;
    try {
      const result = fn(...args);
      if (result && typeof result.catch === 'function') {
        result.catch((err) => {
          store.setState({ error: describeError(err) });
        });
      }
    } catch (err) {
      store.setState({ error: describeError(err) });
    }
  }

  function closeConfirm({ accepted = false } = {}) {
    const pending = pendingConfirm;
    pendingConfirm = null;
    dialogOpen = false;
    if (els.dialog) {
      if (typeof els.dialog.close === 'function' && els.dialog.open) {
        try {
          els.dialog.close();
        } catch {
          // Ignore native dialog close errors in minimal test doubles.
        }
      }
      els.dialog.open = false;
      els.dialog.hidden = true;
    }
    if (accepted && pending && typeof pending.onAccept === 'function') {
      pending.onAccept();
    }
  }

  function openConfirm(plan, onAccept) {
    if (!els.dialog) {
      if (typeof onAccept === 'function') onAccept();
      return plan;
    }
    pendingConfirm = { plan, onAccept };
    dialogOpen = true;
    setText(els.dialogTitle, plan.heading || 'Confirm preset action');
    setText(els.dialogText, plan.message || '');
    setText(els.dialogWarning, plan.warning || '');
    setHidden(els.dialogWarning, !plan.warning);
    if (els.dialogOk) {
      setDisabled(els.dialogOk, false);
      setText(els.dialogOk, plan.confirmLabel || 'Confirm');
    }
    if (els.dialogCancel) setText(els.dialogCancel, plan.cancelLabel || 'Cancel');
    els.dialog.hidden = false;
    if (typeof els.dialog.showModal === 'function') {
      try {
        if (!els.dialog.open) els.dialog.showModal();
      } catch {
        els.dialog.open = true;
      }
    } else {
      els.dialog.open = true;
    }
    return plan;
  }

  function handleLoadClick(name) {
    const view = currentView();
    const item = view.items.find((entry) => entry.name === name);
    if (!item || !item.canLoad) return;
    openConfirm(buildLoadConfirmation(view, name), () => {
      invokeSafely(onLoad, [name]);
    });
  }

  function handleDeleteClick(name) {
    const view = currentView();
    const item = view.items.find((entry) => entry.name === name);
    if (!item || !item.canDelete) return;
    openConfirm(buildDeleteConfirmation(view, name), () => {
      invokeSafely(onDelete, [name]);
    });
  }

  function handleAutoplayClick(name, forceDisable = false) {
    const view = currentView();
    const isCurrent = Boolean(
      view.autoplayEnabled && view.autoplayName === name && !forceDisable,
    );
    const enable = forceDisable ? false : !isCurrent;
    if (enable) {
      const item = view.items.find((entry) => entry.name === name);
      if (!item || !item.canToggleAutoplay) return;
    } else if (
      !view.connected ||
      !view.listLoaded ||
      view.operationBusy ||
      view.uploading
    ) {
      return;
    }
    openConfirm(buildAutoplayConfirmation(view, name, enable), () => {
      invokeSafely(onSetAutoplay, [enable, name || view.autoplayName || '']);
    });
  }

  function buildItemNode(item, view) {
    const li = doc.createElement('li');
    setClass(li, `preset-item${item.isAutoplay ? ' is-autoplay' : ''}`);
    if (typeof li.setAttribute === 'function') {
      li.setAttribute('data-role', 'preset-item');
      li.setAttribute('data-preset-name', item.name);
    }
    const heading = makeElement(doc, 'div', { class: 'preset-item-heading' });
    const nameSpan = makeElement(
      doc,
      'span',
      { class: 'preset-item-name', 'data-role': 'preset-name' },
      item.name,
    );
    heading.appendChild(nameSpan);
    if (item.isAutoplay) {
      const badge = makeElement(
        doc,
        'span',
        { class: 'preset-badge', 'data-role': 'autoplay-badge' },
        'Autoplay: Starts at boot',
      );
      heading.appendChild(badge);
    }
    li.appendChild(heading);

    const actions = makeElement(doc, 'div', { class: 'preset-item-actions' });
    const buttons = {};

    const loadButton = makeElement(
      doc,
      'button',
      {
        type: 'button',
        'data-action': 'load',
        'data-preset-name': item.name,
        'data-preset-action': 'load',
        'aria-label': `Load preset ${item.name}`,
      },
      'Load',
    );
    setDisabled(loadButton, !item.canLoad);
    if (loadButton.setAttribute && item.loadDisabledReason) {
      loadButton.setAttribute('title', item.loadDisabledReason);
    }
    loadButton.addEventListener('click', () => {
      if (loadButton.disabled) return;
      handleLoadClick(item.name);
    });
    actions.appendChild(loadButton);
    buttons.load = loadButton;

    const autoplayButton = makeElement(
      doc,
      'button',
      {
        type: 'button',
        'data-action': 'autoplay',
        'data-preset-name': item.name,
        'data-preset-action': 'autoplay',
        'aria-label': `${item.isAutoplay ? 'Disable autoplay for' : 'Enable autoplay at boot for'} preset ${item.name}`,
        'aria-pressed': item.isAutoplay ? 'true' : 'false',
      },
      item.isAutoplay ? 'Disable autoplay' : 'Enable autoplay',
    );
    setDisabled(autoplayButton, !item.canToggleAutoplay);
    if (autoplayButton.setAttribute && item.autoplayDisabledReason) {
      autoplayButton.setAttribute('title', item.autoplayDisabledReason);
    }
    autoplayButton.addEventListener('click', () => {
      if (autoplayButton.disabled) return;
      handleAutoplayClick(item.name);
    });
    actions.appendChild(autoplayButton);
    buttons.autoplay = autoplayButton;

    const deleteButton = makeElement(
      doc,
      'button',
      {
        type: 'button',
        'data-action': 'delete',
        'data-preset-name': item.name,
        'data-preset-action': 'delete',
        'aria-label': `Delete preset ${item.name}`,
      },
      'Delete',
    );
    setDisabled(deleteButton, !item.canDelete);
    if (deleteButton.setAttribute && item.deleteDisabledReason) {
      deleteButton.setAttribute('title', item.deleteDisabledReason);
    }
    deleteButton.addEventListener('click', () => {
      if (deleteButton.disabled) return;
      handleDeleteClick(item.name);
    });
    actions.appendChild(deleteButton);
    buttons.delete = deleteButton;

    li.appendChild(actions);
    itemButtons.push({ name: item.name, root: li, buttons });
    return li;
  }

  function renderList(view) {
    const signature = JSON.stringify({
      connected: view.connected,
      listLoaded: view.listLoaded,
      loading: view.loading,
      busy: view.busy,
      uploading: view.uploading,
      playing: view.playing,
      names: view.names,
      autoplayEnabled: view.autoplayEnabled,
      autoplayName: view.autoplayName,
    });
    if (signature === lastListSignature) return;
    lastListSignature = signature;
    itemButtons = [];
    if (typeof list.replaceChildren === 'function') list.replaceChildren();
    else list.textContent = '';
    for (const item of view.items) {
      list.appendChild(buildItemNode(item, view));
    }
  }

  function render(state = store.getState()) {
    if (disposed) return null;
    const editorDirty =
      typeof isEditorDirty === 'function' ? isEditorDirty() === true : false;
    const view = buildPresetLibraryViewModel(state, { editorDirty });

    if (
      dialogOpen &&
      (!view.connected || view.operationBusy || view.uploading)
    ) {
      closeConfirm({ accepted: false });
    }
    if (els.dialog && !dialogOpen) {
      els.dialog.hidden = true;
      els.dialog.open = false;
    }

    setText(els.summary, view.summaryText);
    setDataState(
      els.summary,
      view.loading ? 'loading' : view.listLoaded ? 'ready' : 'unloaded',
    );

    setText(els.autoplayWarning, view.autoplayWarningText);
    setDataState(els.autoplayWarning, view.autoplayEnabled ? 'enabled' : 'off');
    const canGlobalDisable =
      view.connected &&
      view.listLoaded &&
      view.autoplayEnabled &&
      !view.operationBusy &&
      !view.uploading;
    setHidden(els.autoplayDisable, !canGlobalDisable);
    setDisabled(els.autoplayDisable, !canGlobalDisable);
    if (els.autoplayDisable) {
      els.autoplayDisable.setAttribute(
        'aria-label',
        `Disable autoplay for ${view.autoplayName || 'current preset'}`,
      );
      els.autoplayDisable.title = canGlobalDisable ? '' : view.modifyDisabledReason || '';
    }

    if (els.deviceError) {
      els.deviceError.textContent = view.deviceErrorNotice || '';
      els.deviceError.hidden = !view.deviceErrorNotice;
    }
    setText(els.message, view.message || '');
    setHidden(els.message, !view.message);
    setText(els.error, view.errorText || '');
    setHidden(els.error, !view.errorText);

    // Name input and save form.
    if (els.nameInput.value !== draftName) els.nameInput.value = draftName;
    const maxNameLength = view.limits.max_name_length;
    els.nameInput.maxLength = maxNameLength;
    if (typeof els.nameInput.setAttribute === 'function') {
      els.nameInput.setAttribute('maxlength', String(maxNameLength));
    }
    const inputDisabled =
      !view.connected || view.operationBusy || view.uploading;
    setDisabled(els.nameInput, inputDisabled);

    const validation = validatePresetNameInput(draftName, view.limits);
    const evaluation = evaluatePresetSave(view, draftName);
    let hintText = evaluation.message;
    let hintState = '';
    if (draftName.length > 0 && !validation.valid) {
      hintText = validation.message;
      hintState = 'invalid';
    } else if (evaluation.canSubmit) {
      hintState = 'valid';
    }
    setText(els.nameHint, hintText);
    setDataState(els.nameHint, hintState);
    setDisabled(els.saveButton, !evaluation.canSubmit);
    if (els.saveButton && typeof els.saveButton.setAttribute === 'function') {
      els.saveButton.setAttribute('title', evaluation.reason || '');
    }

    if (els.saveWarning) {
      els.saveWarning.textContent = view.saveNote || '';
      els.saveWarning.hidden = !view.saveNote;
      setDataState(els.saveWarning, view.editorDirty ? 'warn' : '');
    }

    setDisabled(els.refresh, !view.canRefresh);
    if (els.refresh) {
      els.refresh.title = view.refreshDisabledReason || '';
    }
    if (els.empty) {
      els.empty.textContent = view.emptyText || '';
      els.empty.hidden = !view.emptyText;
    }

    renderList(view);
    return view;
  }

  els.nameInput.addEventListener('input', () => {
    draftName =
      typeof els.nameInput.value === 'string'
        ? els.nameInput.value
        : String(els.nameInput.value ?? '');
    render(store.getState());
  });

  els.saveButton.addEventListener('click', () => {
    if (els.saveButton.disabled) return;
    const view = currentView();
    const evaluation = evaluatePresetSave(view, draftName);
    if (!evaluation.canSubmit) return;
    const submittedName = evaluation.name;
    if (typeof onSave !== 'function') return;
    const clearOnSuccess = () => {
      if (draftName !== submittedName) return;
      draftName = '';
      render(store.getState());
    };
    try {
      const result = onSave(submittedName);
      if (result && typeof result.then === 'function') {
        result
          .then((ok) => {
            if (ok === true) clearOnSuccess();
          })
          .catch((err) => {
            store.setState({ error: describeError(err) });
          });
      } else if (result === true) {
        clearOnSuccess();
      }
    } catch (err) {
      store.setState({ error: describeError(err) });
    }
  });

  if (els.refresh) {
    els.refresh.addEventListener('click', () => {
      if (els.refresh.disabled) return;
      invokeSafely(onRefresh, []);
    });
  }

  if (els.autoplayDisable) {
    els.autoplayDisable.addEventListener('click', () => {
      if (els.autoplayDisable.disabled) return;
      const view = currentView();
      if (!view.connected || !view.autoplayEnabled || view.operationBusy) return;
      handleAutoplayClick(view.autoplayName, true);
    });
  }

  if (els.dialogOk) {
    els.dialogOk.addEventListener('click', () => {
      if (!dialogOpen) return;
      const view = currentView();
      if (!view.connected || view.operationBusy || view.uploading) {
        closeConfirm({ accepted: false });
        return;
      }
      closeConfirm({ accepted: true });
    });
  }
  if (els.dialogCancel) {
    els.dialogCancel.addEventListener('click', () => {
      closeConfirm({ accepted: false });
    });
  }
  if (els.dialog) {
    els.dialog.addEventListener('close', () => {
      if (dialogOpen) closeConfirm({ accepted: false });
    });
    els.dialog.addEventListener('cancel', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      closeConfirm({ accepted: false });
    });
  }

  render(store.getState());

  return {
    elements: els,
    render,
    getDraftName: () => draftName,
    setDraftName(value) {
      draftName = typeof value === 'string' ? value : String(value ?? '');
      render(store.getState());
      return draftName;
    },
    getNameValidation: () => validatePresetNameInput(draftName, currentView().limits),
    openConfirm,
    closeConfirm,
    confirmAccept() {
      if (els.dialogOk) els.dialogOk.dispatch('click');
    },
    confirmCancel() {
      if (els.dialogCancel) els.dialogCancel.dispatch('click');
    },
    getPendingConfirm: () =>
      pendingConfirm ? { ...pendingConfirm, plan: { ...pendingConfirm.plan } } : null,
    isConfirmOpen: () => dialogOpen,
    getItemButtons: () => itemButtons,
    dispose() {
      disposed = true;
      pendingConfirm = null;
      dialogOpen = false;
      if (typeof list.replaceChildren === 'function') list.replaceChildren();
      else list.textContent = '';
      itemButtons = [];
    },
  };
}
