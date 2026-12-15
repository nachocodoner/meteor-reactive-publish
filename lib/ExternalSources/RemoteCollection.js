import { AsyncTracker } from '../ReactiveAsync/AsyncTracker';
import { observeUntracked } from '../PublicationContext';
import { EJSON } from 'meteor/ejson';
import { SharedReads } from './SharedReads';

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
      source.release(computation);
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
  if (cursor.scope !== undefined) {
    const input = [cursor.scope, cursor.selector, cursor.options];
    const key = EJSON.stringify(input);
    // Order matters for multi-column sorts. Reject lossy EJSON encodings
    // (for example undefined) before using them to identify a shared query.
    if (!EJSON.equals(input, EJSON.parse(key), { keyOrderSensitive: true }))
      throw new TypeError('Shared queries require EJSON selectors and options');
    resource = collection.shared.get(key) || new ObservedQuery(cursor, key);
  } else if (typeof collection.source.observe === 'function') {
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

function subscribeToChanges(adapter, refresh) {
  const handle = adapter.subscribe(refresh);
  if (typeof handle === 'function')
    return { ready: Promise.resolve(), stop: () => handle() };

  if (
    typeof handle?.stop !== 'function' ||
    typeof handle.ready?.then !== 'function'
  ) {
    if (typeof handle?.stop === 'function') handle.stop();
    throw new TypeError(
      'subscribe must synchronously return an unsubscribe function or { ready: Promise, stop() }'
    );
  }
  // Keep the original handle: a reconnecting driver can replace its ready promise.
  return handle;
}

// Snapshot the dependencies before running anything: a rerun removes and
// re-registers its own edges. Only independent publications can run in parallel.
// Keep sibling autoruns and standalone computations in their original order.
function refreshPublications(dependency, limit) {
  const dependents = dependency._dependents;
  if (!dependents.size) return;
  if (dependents.size === 1 || limit === 1) return dependency.changed();

  const groups = new Map();
  for (const computation of dependents.values()) {
    const owner = computation._publication;
    let group = groups.get(owner);
    if (!group) groups.set(owner, (group = []));
    group.push(computation);
  }
  if (groups.size === 1) return dependency.changed();

  // A worker takes the next subscription as soon as its current one settles.
  const queue = groups.values();
  async function worker() {
    for (const group of queue) {
      for (const computation of group) {
        try {
          await computation.run();
        } catch (error) {
          console.error(error);
        }
      }
    }
  }
  return Promise.all(
    Array.from({ length: Math.min(groups.size, limit) }, worker)
  );
}

// Both protocols use the same scheduler. Keep driver callbacks outside the
// publication context and preserve one trailing pass if a run is in flight.
function openListener(notify, start, signal) {
  let active = true,
    queued = false,
    dirty = false,
    pending = false;
  function invalidate() {
    if (!active || queued) return;
    queued = true;
    queueMicrotask(() =>
      observeUntracked(async () => {
        queued = false;
        if (!active) return;
        // Queue shared reads once per burst, even while a previous batch of
        // isolated publications is still waiting for its own reads.
        signal?.();
        dirty = true;
        if (pending) return;
        pending = true;
        try {
          while (dirty && active) {
            dirty = false;
            await notify();
          }
        } finally {
          pending = false;
        }
      })
    );
  }
  let stop;
  try {
    stop = observeUntracked(() => start(invalidate));
  } catch (error) {
    active = false;
    throw error;
  }
  return () => {
    active = false;
    stop();
  };
}

class ObservedQuery {
  constructor(cursor, key) {
    this.cursor = new RemoteCursor(
      cursor.collection,
      cursor.selector,
      cursor.options
    );
    this.key = key;
    this.users = 0;
    this.waiters = new Map();
    this.dependency = new AsyncTracker.Dependency();
  }

  matches({ collection, selector, options }) {
    const exact = { keyOrderSensitive: true };
    return (
      this.key === undefined &&
      this.cursor.collection === collection &&
      EJSON.equals(this.cursor.selector, selector, exact) &&
      EJSON.equals(this.cursor.options, options, exact)
    );
  }

  retain() {
    if (this.users) {
      this.users++;
      return;
    }
    const { collection, selector, options } = this.cursor;
    // Give each subscriber its own scheduled rerun. A slow publication must
    // not delay another consumer of the same delivered snapshot.
    const notify = () =>
      this.key === undefined
        ? this.dependency.changed()
        : this.dependency.changedSync();
    this.stop = openListener(notify, (invalidate) => {
      let unsubscribe,
        closed = false;
      const stop = () => {
        closed = true;
        this.wakeAll();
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
        if (initial) this.wakeAll();
        else invalidate();
      };
      unsubscribe =
        typeof collection.source.observe === 'function'
          ? collection.source.observe(selector, options, { next, error })
          : collection.sharedReads.observe(this.cursor, next, error);
      if (typeof unsubscribe !== 'function') {
        closed = true;
        throw new TypeError('observe must return an unsubscribe function');
      }
      // Some providers deliver an error before returning the handle.
      if (closed) stop();
      return stop;
    });
    this.users = 1;
    if (this.key !== undefined) collection.shared.set(this.key, this);
  }

  wakeAll() {
    for (const waiters of this.waiters.values())
      for (const resolve of waiters) resolve();
    this.waiters.clear();
  }

  async snapshot(computation) {
    if (this.rows === undefined && !this.failure) {
      await new Promise((resolve) => {
        let waiters = this.waiters.get(computation);
        if (!waiters) this.waiters.set(computation, (waiters = []));
        waiters.push(resolve);
      });
    }
    if (computation.stopped) return [];
    if (this.failure) throw this.failure;
    return EJSON.clone(this.rows);
  }

  release(computation) {
    // One consumer may stop before the shared listener delivers its first row.
    for (const resolve of this.waiters.get(computation) || []) resolve();
    this.waiters.delete(computation);
    if (--this.users) return;
    if (this.key !== undefined) this.cursor.collection.shared.delete(this.key);
    this.stop();
  }
}

class RemoteCursor {
  constructor(collection, selector, options, scope) {
    this.collection = collection;
    this.selector = EJSON.clone(selector);
    this.options = EJSON.clone(options);
    this.scope = scope;
  }

  share(scope) {
    if (typeof scope !== 'string' || !scope.length)
      throw new TypeError(
        'A shared query requires a nonempty authorization scope'
      );
    return new RemoteCursor(
      this.collection,
      this.selector,
      this.options,
      scope
    );
  }

  async fetchAsync() {
    const computation = AsyncTracker.currentComputation();
    try {
      if (computation) {
        if (computation.stopped) return [];
        const resource = track(this, computation);
        if (resource instanceof ObservedQuery)
          return await resource.snapshot(computation);
        await resource.listener.ready;
        if (computation.stopped) return [];
      }
      const rows = await this.collection.source.read(
        this.selector,
        this.options
      );
      return computation?.stopped ? [] : validateSnapshot(rows);
    } catch (error) {
      // DDP treats a rejected returned cursor as a subscription-wide error.
      // A child retired during this await no longer owns the subscription.
      if (computation?.stopped) return [];
      throw error;
    }
  }

  _getCollectionName() {
    return this.collection.name;
  }

  async _publishCursor(publication) {
    const computation = AsyncTracker.currentComputation();
    if (!computation)
      throw new Error(
        'Return a Remote Collection cursor inside this.autorun or Meteor.publishReactive'
      );
    const rows = await this.fetchAsync();
    if (computation.stopped) return;
    // The existing publication wrapper reconciles memberships at the end of
    // this run, including empty results. DDP owns the session merge.
    for (const { _id, ...fields } of rows)
      publication.added(this.collection.name, _id, fields);
  }
}

export class RemoteCollection {
  constructor(name, adapter, { maxConcurrentReads = 8 } = {}) {
    if (!safeKey(name)) throw new TypeError('Expected a valid collection name');
    if (typeof adapter?.read !== 'function')
      throw new TypeError('An adapter must provide read(selector, options)');
    if (
      typeof adapter.subscribe !== 'function' &&
      typeof adapter.observe !== 'function'
    )
      throw new TypeError(
        'Provide subscribe(refresh) for change signals or observe(selector, options, callbacks) for snapshots'
      );
    this.name = name;
    this.source = adapter;
    if (!Number.isSafeInteger(maxConcurrentReads) || maxConcurrentReads < 1)
      throw new TypeError('maxConcurrentReads must be a positive integer');
    this.shared = new Map();
    this.sharedReads = new SharedReads(this, maxConcurrentReads);
    this.users = 0;
    this.dependency = new AsyncTracker.Dependency();
  }

  retain() {
    if (!this.users) {
      this.stop = openListener(
        () =>
          refreshPublications(this.dependency, this.sharedReads.concurrency),
        (invalidate) => {
          const handle = subscribeToChanges(this.source, invalidate);
          this.listener = handle;
          return () => handle.stop();
        },
        () => this.sharedReads.invalidate()
      );
    }
    this.users++;
  }

  release() {
    if (--this.users === 0) {
      this.listener = null;
      const stop = this.stop;
      this.stop = null;
      stop();
    }
  }

  find(selector = {}, options = {}) {
    return new RemoteCursor(this, selector, options);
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
