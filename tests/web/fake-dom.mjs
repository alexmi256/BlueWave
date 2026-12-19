/**
 * Minimal DOM stubs for Node tests of the motor panel component. This is not
 * a full DOM implementation; it supports exactly the selectors, properties and
 * events the panel uses so template cloning/event wiring can be tested without
 * npm dependencies.
 */

function datasetFromAttrs(attrs) {
  const dataset = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (!key.startsWith('data-')) continue;
    const prop = key
      .slice(5)
      .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    dataset[prop] = value;
  }
  return dataset;
}

export class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.dataset = datasetFromAttrs(attrs);
    this.children = [];
    this.parent = null;
    this.listeners = new Map();
    this._textContent = '';
    this.value = attrs.value ?? '';
    this.min = attrs.min ?? '';
    this.max = attrs.max ?? '';
    this.step = attrs.step ?? '';
    this.disabled = 'disabled' in attrs;
    this.checked = 'checked' in attrs;
    this.hidden = 'hidden' in attrs;
    this.id = attrs.id ?? '';
    this.htmlFor = attrs.for ?? '';
    const classes = new Set(
      String(attrs.class ?? '')
        .split(/\s+/)
        .filter(Boolean),
    );
    this.classList = {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      contains(name) {
        return classes.has(name);
      },
    };
  }

  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this.children.map((child) => child.textContent).join('');
  }

  set textContent(value) {
    this._textContent = String(value);
    this.children = [];
  }

  get options() {
    return this.children.filter((child) => child.tagName === 'OPTION');
  }

  appendChild(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes) {
    this.children = [];
    for (const node of nodes) {
      if (!node) continue;
      if (Array.isArray(node.children)) {
        for (const child of node.children) this.appendChild(child);
      } else {
        this.appendChild(node);
      }
    }
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }

  getAttribute(name) {
    return this.attrs[name];
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type, event = {}) {
    const base = {
      target: this,
      preventDefault() {},
      ...event,
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(base);
  }

  blur() {
    this.dispatch('blur');
  }

  matches(selector) {
    if (/^\.[A-Za-z0-9_-]+$/.test(selector)) {
      const name = selector.slice(1);
      return String(this.attrs.class ?? '')
        .split(/\s+/)
        .includes(name);
    }
    const tagMatch = selector.match(/^[a-z][a-z0-9-]*/i);
    if (tagMatch && this.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) {
      return false;
    }
    const attrRe = /\[([a-zA-Z0-9_-]+)="([^"]*)"\]/g;
    let matchedAttr = false;
    let match;
    while ((match = attrRe.exec(selector)) !== null) {
      matchedAttr = true;
      const [, name, value] = match;
      if (this.attrs[name] !== value) return false;
    }
    if (!tagMatch && !matchedAttr) return false;
    // Reject unsupported compound selector syntax rather than silently matching.
    const remainder = selector
      .replace(/^[a-z][a-z0-9-]*/i, '')
      .replace(attrRe, '');
    return remainder === '';
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export function createFakeContainer() {
  return new FakeElement('div', { id: 'motor-panels' });
}

function makeInput(attrs) {
  return new FakeElement('input', attrs);
}

function makeFieldRow(field, initialValue, min, max, labelText) {
  const row = new FakeElement('div', { class: 'control-row' });
  const label = new FakeElement('label', {
    'data-label': field,
    for: `motor-1-${field}`,
  });
  label.textContent = labelText;
  const pair = new FakeElement('div', { class: 'control-pair' });
  const slider = makeInput({
    type: 'range',
    'data-field': field,
    'data-kind': 'slider',
    min: String(min),
    max: String(max),
    step: '1',
    value: String(initialValue),
  });
  const number = makeInput({
    type: 'number',
    'data-field': field,
    'data-kind': 'number',
    id: `motor-1-${field}`,
    min: String(min),
    max: String(max),
    step: '1',
    value: String(initialValue),
  });
  const unit = new FakeElement('span', { class: 'unit' });
  pair.appendChild(slider);
  pair.appendChild(number);
  pair.appendChild(unit);
  const hint = new FakeElement('p', {
    class: 'hint',
    'data-hint': field,
  });
  row.appendChild(label);
  row.appendChild(pair);
  row.appendChild(hint);
  return row;
}

export function createPanelTree() {
  const root = new FakeElement('article', {
    class: 'motor-panel',
    'data-role': 'motor-panel',
  });
  const header = new FakeElement('header', { class: 'panel-header' });
  const titleWrap = new FakeElement('div');
  const title = new FakeElement('h3', { 'data-role': 'title' });
  const slot = new FakeElement('p', { 'data-role': 'slot' });
  const fittedBadge = new FakeElement('p', {
    'data-role': 'fitted-badge',
    hidden: '',
  });
  titleWrap.appendChild(title);
  titleWrap.appendChild(slot);
  titleWrap.appendChild(fittedBadge);
  const state = new FakeElement('p', { 'data-role': 'state' });
  header.appendChild(titleWrap);
  header.appendChild(state);
  root.appendChild(header);

  const fieldset = new FakeElement('fieldset', {
    'data-role': 'fieldset',
    class: 'motor-fieldset',
  });
  const legend = new FakeElement('legend');
  fieldset.appendChild(legend);

  const enableRow = new FakeElement('div', { class: 'control-row' });
  const enableLabel = new FakeElement('label', { class: 'checkbox-label' });
  const enabled = makeInput({
    type: 'checkbox',
    'data-control': 'enabled',
  });
  const enabledLabelText = new FakeElement('span', {
    'data-role': 'enabled-label',
  });
  enableLabel.appendChild(enabled);
  enableLabel.appendChild(enabledLabelText);
  enableRow.appendChild(enableLabel);
  fieldset.appendChild(enableRow);

  const waveformRow = new FakeElement('div', { class: 'control-row' });
  const waveformLabel = new FakeElement('label', {
    'data-label': 'waveform',
    for: 'motor-1-waveform',
  });
  const waveform = new FakeElement('select', {
    'data-control': 'waveform',
    id: 'motor-1-waveform',
  });
  for (const [value, text] of [
    [0, 'Off'],
    [1, 'Sine'],
    [2, 'Triangle'],
    [3, 'Pulse'],
  ]) {
    const option = new FakeElement('option', { value: String(value) });
    option.textContent = text;
    waveform.appendChild(option);
  }
  waveform.value = '0';
  waveformRow.appendChild(waveformLabel);
  waveformRow.appendChild(waveform);
  fieldset.appendChild(waveformRow);

  fieldset.appendChild(
    makeFieldRow('frequency_hz', 200, 20, 1000, 'Frequency'),
  );
  fieldset.appendChild(makeFieldRow('amplitude_pct', 0, 0, 100, 'Amplitude'));
  const effective = new FakeElement('p', {
    class: 'panel-effective',
    'data-role': 'effective-amplitude',
  });
  fieldset.appendChild(effective);
  fieldset.appendChild(makeFieldRow('phase_deg', 0, 0, 360, 'Phase'));
  fieldset.appendChild(makeFieldRow('ramp_ms', 50, 20, 5000, 'Ramp / glide'));

  root.appendChild(fieldset);
  return root;
}

export function createFakeTemplate() {
  return {
    id: 'motor-panel-template',
    content: {
      cloneNode() {
        return { children: [createPanelTree()] };
      },
    },
  };
}

function makeSimpleInput(attrs) {
  return new FakeElement('input', attrs);
}

export function createSequenceStepTree() {
  const root = new FakeElement('article', {
    class: 'sequence-step',
    'data-role': 'sequence-step',
  });
  const header = new FakeElement('header', { class: 'sequence-step-header' });
  const title = new FakeElement('h3', { 'data-role': 'step-title' });
  header.appendChild(title);
  const durationRow = new FakeElement('div', { class: 'step-duration-row' });
  const durationLabel = new FakeElement('label');
  const duration = makeSimpleInput({
    type: 'number',
    'data-step-field': 'duration_ms',
    min: '1',
    max: '65535',
    step: '1',
    value: '1000',
  });
  durationLabel.appendChild(duration);
  durationRow.appendChild(durationLabel);
  header.appendChild(durationRow);
  const actions = new FakeElement('div', {
    class: 'step-actions',
    role: 'group',
    'aria-label': 'Step actions',
  });
  for (const action of ['move-up', 'move-down', 'duplicate', 'remove']) {
    const button = new FakeElement('button', {
      type: 'button',
      'data-action': action,
    });
    actions.appendChild(button);
  }
  header.appendChild(actions);
  root.appendChild(header);
  const durationHint = new FakeElement('p', {
    class: 'hint',
    'data-role': 'step-duration',
  });
  root.appendChild(durationHint);

  const motors = new FakeElement('div', { class: 'step-motors' });
  for (let index = 0; index < 3; index += 1) {
    const fieldset = new FakeElement('fieldset', {
      class: 'step-motor',
      'data-motor-index': String(index),
    });
    const legend = new FakeElement('legend');
    fieldset.appendChild(legend);
    const waveformLabel = new FakeElement('label');
    waveformLabel.textContent = 'Waveform';
    const waveform = new FakeElement('select', {
      'data-motor-field': 'waveform',
    });
    for (const [value, text] of [
      [0, 'Off'],
      [1, 'Sine'],
      [2, 'Triangle'],
      [3, 'Pulse'],
    ]) {
      const option = new FakeElement('option', { value: String(value) });
      option.textContent = text;
      waveform.appendChild(option);
    }
    waveformLabel.appendChild(waveform);
    fieldset.appendChild(waveformLabel);
    for (const [field, value] of [
      ['frequency_hz', 200],
      ['amplitude_pct', 0],
      ['phase_deg', 0],
      ['ramp_ms', 50],
    ]) {
      const label = new FakeElement('label');
      label.textContent = field;
      const input = makeSimpleInput({
        type: 'number',
        'data-motor-field': field,
        min: '0',
        max: '65535',
        step: '1',
        value: String(value),
      });
      label.appendChild(input);
      fieldset.appendChild(label);
    }
    const note = new FakeElement('p', {
      class: 'hint',
      'data-role': 'motor-note',
    });
    fieldset.appendChild(note);
    motors.appendChild(fieldset);
  }
  root.appendChild(motors);
  return root;
}

export function createFakeSequenceTemplate() {
  return {
    id: 'sequence-step-template',
    content: {
      cloneNode() {
        const tree = createSequenceStepTree();
        return {
          children: [tree],
          querySelector(selector) {
            return tree.matches(selector) ? tree : tree.querySelector(selector);
          },
        };
      },
    },
  };
}
