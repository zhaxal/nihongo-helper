import { useSyncExternalStore } from 'react';

/**
 * A value outside React that React can watch.
 *
 * Most writers in this app are websocket and audio callbacks, not the UI,
 * and they arrive in bursts: a final transcript and the turn boundary after
 * it can land in the same tick. Holding state here lets each writer read what
 * the previous one just wrote, while components subscribe tear-free. It also
 * lets the floating window render the same state from another document.
 */
export interface Store<T> {
  get(): T;
  set(next: T | ((prev: T) => T)): void;
  subscribe(listener: () => void): () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      const value = typeof next === 'function' ? (next as (prev: T) => T)(state) : next;
      if (Object.is(value, state)) return;
      state = value;
      listeners.forEach((l) => l());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/**
 * Subscribes to one slice. The selector must return something already in the
 * state (or a primitive): building a new object here would re-render forever.
 */
export function useStore<T, U>(store: Store<T>, select: (state: T) => U): U {
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}
