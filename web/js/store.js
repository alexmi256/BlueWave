/**
 * Tiny synchronous state store for the page-level connection/device state.
 * No framework; subscribers receive the latest state snapshot.
 */

export function createStore(initialState = {}) {
  let state = { ...initialState };
  const listeners = new Set();
  return {
    getState() {
      return state;
    },
    setState(patch) {
      const next =
        typeof patch === 'function' ? patch(state) : { ...state, ...patch };
      state = next;
      for (const listener of Array.from(listeners)) {
        listener(state);
      }
      return state;
    },
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError('listener must be a function');
      }
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
