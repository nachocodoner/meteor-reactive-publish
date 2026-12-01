import { AsyncTracker } from 'meteor/nachocodoner:reactive-publish';
import { observeUntracked } from 'meteor/nachocodoner:reactive-publish/lib/PublicationContext';
import { EJSON } from 'meteor/ejson';

const computations = new WeakMap();

// Keep a source across consecutive runs. A computation that switches sources
// releases its old listener after its new dependencies have been established.
function track(collection, computation) {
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
  state.seen.add(collection);
  if (!state.active.has(collection)) {
    collection.retain();
    state.active.add(collection);
  }
  collection.dependency.depend();
  return collection.listener.ready;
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
      await track(this.collection, computation);
      if (computation.stopped) return [];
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
      typeof source.watch !== 'function'
    )
      throw new TypeError(
        'ExternalCollection requires a collection name and source.read and source.watch functions'
      );
    this.name = name;
    this.source = source;
    this.users = 0;
    this.dependency = new AsyncTracker.Dependency();
  }

  retain() {
    if (!this.users) {
      // Detach driver callbacks from the computation that opened the listener.
      const token = {};
      this.token = token;
      const invalidate = () => {
        if (this.token !== token) return;
        token.dirty = true;
        if (token.pending) return;
        token.pending = true;
        queueMicrotask(() =>
          observeUntracked(async () => {
            try {
              while (token.dirty && this.token === token) {
                token.dirty = false;
                await this.dependency.changed();
              }
            } finally {
              token.pending = false;
            }
          })
        );
      };
      this.listener = observeUntracked(() => this.source.watch(invalidate));
      if (
        !this.listener ||
        typeof this.listener.stop !== 'function' ||
        typeof this.listener.ready?.then !== 'function'
      ) {
        this.token = null;
        if (typeof this.listener?.stop === 'function') this.listener.stop();
        this.listener = null;
        throw new TypeError('watch must return { ready: Promise, stop() }');
      }
    }
    this.users++;
  }

  release() {
    if (--this.users === 0) {
      this.token = null;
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
