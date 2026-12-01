import { AsyncTracker } from 'meteor/nachocodoner:reactive-publish';
import { observeUntracked } from 'meteor/nachocodoner:reactive-publish/lib/PublicationContext';
import { EJSON } from 'meteor/ejson';

const computations = new WeakMap();

// Keep a source across consecutive runs. A computation that switches sources
// releases its old listener after its new dependencies have been established.
function track(cursor, computation) {
  let state = computations.get(computation);
  if (!state) {
    state = { active: new Set(), seen: new Set() };
    computations.set(computation, state);
    const release = (source) => {
      state.active.delete(source);
      source.release();
    };
    computation.beforeRun(() => state.seen.clear());
    computation.afterRun(() => {
      for (const source of state.active) {
        if (!state.seen.has(source)) release(source);
      }
    });
    computation.onStop(() => {
      for (const source of state.active) release(source);
      computations.delete(computation);
    });
  }
  const { collection } = cursor;
  let resource = collection;
  if (typeof collection.source.observe === 'function') {
    resource =
      [...state.active].find(
        (entry) => entry instanceof ObservedQuery && entry.matches(cursor)
      ) || new ObservedQuery(cursor);
  }
  state.seen.add(resource);
  if (!state.active.has(resource)) {
    resource.retain();
    state.active.add(resource);
  }
  resource.dependency.depend();
  return resource;
}

function safeKey(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !(value in Object.prototype)
  );
}

function validateSnapshot(rows) {
  if (!Array.isArray(rows)) throw new TypeError('read must return an array');
  const ids = new Set();
  for (const row of rows) {
    if (
      !row ||
      Object.getPrototypeOf(row) !== Object.prototype ||
      !Object.hasOwn(row, '_id') ||
      !safeKey(row._id) ||
      ids.has(row._id)
    ) {
      throw new Error(
        'Expected plain documents with distinct, nonempty, safe string _ids'
      );
    }
    for (const key of Object.keys(row)) {
      if (
        !safeKey(key) ||
        key.includes('.') ||
        key.startsWith('$') ||
        row[key] === undefined
      )
        throw new Error('Invalid or undefined top-level document field');
    }
    ids.add(row._id);
  }
  return rows;
}

// Both protocols use the same scheduler. Keep driver callbacks outside the
// publication context and preserve one trailing pass if a run is in flight.
function openListener(dependency, start) {
  let active = true,
    dirty = false,
    pending = false;
  function invalidate() {
    if (!active) return;
    dirty = true;
    if (pending) return;
    pending = true;
    queueMicrotask(() =>
      observeUntracked(async () => {
        try {
          while (dirty && active) {
            dirty = false;
            await dependency.changed();
          }
        } finally {
          pending = false;
        }
      })
    );
  }
  const handle = observeUntracked(() => start(invalidate));
  if (
    typeof handle?.stop !== 'function' ||
    typeof handle.ready?.then !== 'function'
  ) {
    active = false;
    if (typeof handle?.stop === 'function') handle.stop();
    throw new TypeError('watch must return { ready: Promise, stop() }');
  }
  return {
    // PostgreSQL renews readiness when its listening session disconnects.
    get ready() {
      return handle.ready;
    },
    stop() {
      active = false;
      handle.stop();
    },
  };
}

class ObservedQuery {
  constructor(cursor) {
    this.cursor = cursor;
    this.dependency = new AsyncTracker.Dependency();
  }

  matches({ collection, selector, options }) {
    const exact = { keyOrderSensitive: true };
    return (
      this.cursor.collection === collection &&
      EJSON.equals(this.cursor.selector, selector, exact) &&
      EJSON.equals(this.cursor.options, options, exact)
    );
  }

  retain() {
    const { collection, selector, options } = this.cursor;
    this.listener = openListener(this.dependency, (invalidate) => {
      let settle,
        unsubscribe,
        closed = false;
      const ready = new Promise((resolve) => {
        settle = resolve;
      });
      const stop = () => {
        closed = true;
        settle();
        const detach = unsubscribe;
        unsubscribe = undefined;
        detach?.();
      };
      const error = (failure) => {
        if (closed) return;
        this.failure =
          failure instanceof Error ? failure : new Error(String(failure));
        stop();
        if (this.rows !== undefined) invalidate();
      };
      const next = (rows) => {
        if (closed) return;
        const initial = this.rows === undefined;
        try {
          validateSnapshot(rows);
          if (!initial && EJSON.equals(this.rows, rows)) return;
          this.rows = EJSON.clone(rows);
        } catch (failure) {
          error(failure);
          return;
        }
        if (initial) settle();
        else invalidate();
      };
      unsubscribe = collection.source.observe(selector, options, {
        next,
        error,
      });
      if (typeof unsubscribe !== 'function') {
        closed = true;
        throw new TypeError('observe must return an unsubscribe function');
      }
      // Some providers deliver an error before returning the handle.
      if (closed) stop();
      return { ready, stop };
    });
  }

  snapshot() {
    if (this.failure) throw this.failure;
    return EJSON.clone(this.rows);
  }

  release() {
    this.listener.stop();
  }
}

class ExternalCursor {
  constructor(collection, selector, options) {
    this.collection = collection;
    this.selector = EJSON.clone(selector);
    this.options = EJSON.clone(options);
  }

  async fetchAsync() {
    const computation = AsyncTracker.currentComputation();
    if (computation) {
      if (computation.stopped) return [];
      const resource = track(this, computation);
      await resource.listener.ready;
      if (computation.stopped) return [];
      if (resource instanceof ObservedQuery) return resource.snapshot();
    }
    const rows = await this.collection.source.read(this.selector, this.options);
    return computation?.stopped ? [] : validateSnapshot(rows);
  }

  _getCollectionName() {
    return this.collection.name;
  }

  async _publishCursor(publication) {
    const computation = AsyncTracker.currentComputation();
    if (!computation)
      throw new Error(
        'Return an external cursor inside publication.autorun or publishReactive'
      );
    const rows = await this.fetchAsync();
    if (computation.stopped) return;
    // The existing publication wrapper reconciles memberships at the end of
    // this run, including empty results. DDP owns the session merge.
    for (const { _id, ...fields } of rows)
      publication.added(this.collection.name, _id, fields);
  }
}

export class ExternalCollection {
  constructor(name, source) {
    if (
      !safeKey(name) ||
      !source ||
      typeof source.read !== 'function' ||
      (typeof source.watch !== 'function' &&
        typeof source.observe !== 'function')
    )
      throw new TypeError(
        'ExternalCollection requires a name, read and either watch or observe'
      );
    this.name = name;
    this.source = source;
    this.users = 0;
    this.dependency = new AsyncTracker.Dependency();
  }

  retain() {
    if (!this.users) {
      this.listener = openListener(this.dependency, (invalidate) =>
        this.source.watch(invalidate)
      );
    }
    this.users++;
  }

  release() {
    if (--this.users === 0) {
      const listener = this.listener;
      this.listener = null;
      listener.stop();
    }
  }

  find(selector = {}, options = {}) {
    return new ExternalCursor(this, selector, options);
  }

  async write(method, args) {
    if (typeof this.source[method] !== 'function')
      throw new Error('Source does not support ' + method);
    return this.source[method](...args);
  }

  insertAsync(document) {
    return this.write('insert', [document]);
  }
  updateAsync(id, fields) {
    return this.write('update', [id, fields]);
  }
  removeAsync(id) {
    return this.write('remove', [id]);
  }
}
