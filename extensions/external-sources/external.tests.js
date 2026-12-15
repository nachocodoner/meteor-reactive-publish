import { Mongo } from 'meteor/mongo';
import { Meteor } from 'meteor/meteor';
import { Tinytest } from 'meteor/tinytest';
import {
  AsyncTracker,
  ReactiveVarAsync,
} from 'meteor/nachocodoner:reactive-publish';
import { RemoteCollection } from 'meteor/nachocodoner:reactive-publish/remote';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function until(predicate) {
  const end = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('External source did not settle');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function fixture(name, ready = Promise.resolve()) {
  const stats = { starts: 0, stops: 0, reads: 0 };
  const source = {
    read({ group }) {
      stats.reads++;
      return [{ _id: group }];
    },
    subscribe(refresh) {
      stats.starts++;
      stats.notify = refresh;
      return {
        ready,
        stop() {
          stats.stops++;
        },
      };
    },
  };
  return { collection: new RemoteCollection(name, source), source, stats };
}

Tinytest.addAsync(
  'Remote collections - one listener refreshes shared and isolated reads until the last stop',
  async () => {
    const events = new EventEmitter();
    let revision = 0;
    const tasks = new RemoteCollection('tasks', {
      read: () => [{ _id: 'task', revision }],
      subscribe(refresh) {
        events.on('change', refresh);
        return () => events.off('change', refresh);
      },
    });
    const cursor = tasks.find();
    await cursor.fetchAsync();
    assert.equal(events.listenerCount('change'), 0);

    const values = [];
    const readers = [cursor, cursor.share('public')].map((query, i) =>
      AsyncTracker.autorun(async () => {
        values[i] = (await query.fetchAsync())[0].revision;
      })
    );
    try {
      await until(() => values[0] === 0 && values[1] === 0);
      assert.equal(events.listenerCount('change'), 1);
      revision++;
      events.emit('change');
      await until(() => values[0] === 1 && values[1] === 1);
      readers[0].stop();
      revision++;
      events.emit('change');
      await until(() => values[1] === 2);
      assert.equal(values[0], 1);
    } finally {
      readers.forEach((reader) => reader.stop());
    }
    assert.equal(events.listenerCount('change'), 0);
  }
);

Tinytest.addAsync(
  'External sources - share, replace and release dependencies',
  async () => {
    const first = fixture('first'),
      next = fixture('next');
    let selected = first,
      group = 'a';
    const values = [],
      peer = [];
    const main = AsyncTracker.autorun(async () => {
      values.push(
        (await selected.collection.find({ group }).fetchAsync())[0]._id
      );
    });
    const second = AsyncTracker.autorun(async () => {
      peer.push(await first.collection.find({ group: 'b' }).fetchAsync());
    });
    try {
      await until(() => values.length === 1 && peer.length === 1);
      assert.equal(first.stats.starts, 1);
      group = 'c';
      first.stats.notify();
      await until(() => values.at(-1) === 'c' && peer.length === 2);
      selected = next;
      group = 'd';
      await main.run();
      assert.equal(values.at(-1), 'd');
      const before = values.length;
      first.stats.notify();
      await until(() => peer.length === 3);
      assert.equal(values.length, before);
      second.stop();
      assert.equal(first.stats.stops, 1);
      main.stop();
      assert.equal(next.stats.stops, 1);
      next.stats.notify();
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(values.length, before);
    } finally {
      main.stop();
      second.stop();
    }
  }
);

Tinytest.addAsync(
  'External sources - listen before snapshot and re-read after in-flight invalidation',
  async () => {
    const listening = deferred(),
      inFlight = deferred();
    const { collection, source, stats } = fixture('race', listening.promise);
    let revision = 1,
      reads = 0,
      running = 0,
      maxRunning = 0;
    source.read = async () => {
      const value = revision;
      reads++;
      maxRunning = Math.max(maxRunning, ++running);
      if (reads === 1) await inFlight.promise;
      running--;
      return [{ _id: 'row', value }];
    };
    const values = [];
    const comp = AsyncTracker.autorun(async () =>
      values.push((await collection.find().fetchAsync())[0].value)
    );
    try {
      assert.equal(reads, 0);
      listening.resolve();
      await until(() => reads === 1);
      revision++;
      stats.notify();
      stats.notify();
      inFlight.resolve();
      await until(() => values.at(-1) === 2);
      assert.equal(maxRunning, 1);
      assert.equal(stats.starts, 1);
    } finally {
      comp.stop();
    }
  }
);

Tinytest.addAsync(
  'External sources - late snapshot cannot publish after stop',
  async () => {
    const gate = deferred();
    const { collection, source, stats } = fixture('stopped');
    let started = false,
      finished = false,
      added = false;
    source.read = async () => {
      started = true;
      await gate.promise;
      return [{ _id: 'late' }];
    };
    const comp = AsyncTracker.autorun(async () => {
      await collection.find()._publishCursor({
        added() {
          added = true;
        },
      });
      finished = true;
    });
    await until(() => started);
    comp.stop();
    gate.resolve();
    await until(() => finished);
    assert.equal(added, false);
    assert.equal(stats.stops, 1);
  }
);

Tinytest.addAsync(
  'External sources - read-only, one-shot reads and document identity',
  async () => {
    const { collection, source, stats } = fixture('readonly');
    assert.deepEqual(await collection.find({ group: 'one' }).fetchAsync(), [
      { _id: 'one' },
    ]);
    assert.equal(stats.starts, 0);
    for (const write of ['insertAsync', 'updateAsync', 'removeAsync'])
      await assert.rejects(collection[write]({}), /does not support/);
    source.read = () => [{ _id: 'same' }, { _id: 'same' }];
    await assert.rejects(collection.find().fetchAsync(), /distinct/);
    source.read = () => [{ _id: 'ok', obsolete: undefined }];
    await assert.rejects(collection.find().fetchAsync(), /undefined/);
  }
);

const mongo = new Mongo.Collection('mixed_source_mongo');
const external = new RemoteCollection('mixed_source_external', {
  read({ group, scope }) {
    return group === 'first'
      ? [
          { _id: scope, previous: true, nullable: 'before' },
          { _id: scope + 'old' },
        ]
      : [{ _id: scope, nullable: null }, { _id: scope + 'new' }];
  },
  subscribe() {
    return () => {};
  },
});
Meteor.publish('mixedSourcesTest', async function (scope) {
  await mongo.insertAsync({ _id: scope, native: true });
  this.onStop(() => mongo.removeAsync(scope));
  this.autorun(async () => {
    const group = (await this.data('group')) || 'first';
    return [mongo.find(scope), external.find({ group, scope })];
  });
});

Tinytest.addAsync(
  'External sources - failed listener startup releases ownership and a later subscriber can retry',
  async () => {
    const { collection, source } = fixture('retry');
    let starts = 0,
      stops = 0,
      error,
      rows;
    source.subscribe = () => ({
      ready:
        ++starts === 1
          ? Promise.reject(new Error('listener unavailable'))
          : Promise.resolve(),
      stop() {
        stops++;
      },
    });
    const first = AsyncTracker.autorun(async (comp) => {
      try {
        await collection.find().fetchAsync();
      } catch (failure) {
        error = failure;
        comp.stop();
      }
    });
    await until(() => first.stopped);
    assert.match(error.message, /unavailable/);
    assert.equal(stops, 1);
    const next = AsyncTracker.autorun(async () => {
      rows = await collection.find({ group: 'fresh' }).fetchAsync();
    });
    try {
      await until(() => rows);
      assert.deepEqual(rows, [{ _id: 'fresh' }]);
      assert.equal(starts, 2);
    } finally {
      next.stop();
    }
    assert.equal(stops, 2);
  }
);

Tinytest.addAsync(
  'External sources - native snapshots supply the first and later reads without refetching',
  async () => {
    const observers = [];
    let reads = 0,
      group = 'a';
    const collection = new RemoteCollection('stream', {
      async read() {
        reads++;
        return [{ _id: 'once' }];
      },
      observe(selector, options, callbacks) {
        const sub = { selector, options, ...callbacks, stops: 0 };
        observers.push(sub);
        return () => sub.stops++;
      },
    });
    const seen = [];
    const comp = AsyncTracker.autorun(async () => {
      const rows = await collection.find({ group }).fetchAsync();
      seen.push(rows.map((row) => row._id));
      rows.length = 0;
    });
    try {
      assert.equal(observers.length, 1);
      assert.deepEqual(seen, []);
      observers[0].next([]);
      await until(() => seen.length === 1);
      observers[0].next([{ _id: 'initial' }]);
      await until(() => seen.at(-1)?.[0] === 'initial');
      const count = seen.length;
      observers[0].next([{ _id: 'initial' }]);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(seen.length, count);
      await comp.run();
      assert.deepEqual(seen.at(-1), ['initial']);
      assert.equal(observers.length, 1);
      group = 'b';
      const changing = comp.run();
      await until(() => observers.length === 2);
      observers[1].next([{ _id: 'replacement' }]);
      await changing;
      assert.equal(observers[0].stops, 1);
      assert.deepEqual(observers[1].selector, { group: 'b' });
      observers[0].next([{ _id: 'retired' }]);
      comp.stop();
      observers[1].next([{ _id: 'late' }]);
      assert.deepEqual(seen.at(-1), ['replacement']);
      assert.equal(observers[1].stops, 1);
      assert.equal(reads, 0);
      assert.deepEqual(await collection.find().fetchAsync(), [{ _id: 'once' }]);
      assert.equal(reads, 1);
    } finally {
      comp.stop();
    }
  }
);

Tinytest.addAsync(
  'External sources - independent native subscriptions converge during an in-flight run',
  async () => {
    const observers = [];
    const stream = new RemoteCollection('stream', {
      read() {
        throw new Error('Unexpected refetch');
      },
      observe(selector, options, callbacks) {
        observers.push(callbacks);
        return () => {
          callbacks.stopped = true;
        };
      },
    });
    const first = [],
      second = [];
    const gate = deferred();
    const slow = AsyncTracker.autorun(async () => {
      const [row] = await stream.find().fetchAsync();
      first.push(row._id);
      if (first.length === 1) await gate.promise;
    });
    const peer = AsyncTracker.autorun(async () => {
      const [row] = await stream.find().fetchAsync();
      second.push(row._id);
    });
    try {
      assert.equal(observers.length, 2);
      observers[0].next([{ _id: 'first' }]);
      observers[1].next([{ _id: 'peer' }]);
      await until(() => first.length && second.length);
      observers[0].next([{ _id: 'intermediate' }]);
      observers[0].next([{ _id: 'latest' }]);
      gate.resolve();
      await until(() => first.at(-1) === 'latest');
      slow.stop();
      assert.equal(observers[0].stopped, true);
      assert.ok(!observers[1].stopped);
      assert.deepEqual(second, ['peer']);
      observers[1].next([{ _id: 'still-open' }]);
      await until(() => second.at(-1) === 'still-open');
    } finally {
      gate.resolve();
      slow.stop();
      peer.stop();
    }
    assert.equal(observers[1].stopped, true);
  }
);

Tinytest.addAsync(
  'External sources - native listener failures and stop before initial snapshot',
  async () => {
    for (const phase of ['initial error', 'live error', 'pending stop']) {
      let events,
        stops = 0;
      const collection = new RemoteCollection('stream', {
        read() {
          throw new Error('Unexpected refetch');
        },
        observe(selector, options, callbacks) {
          events = callbacks;
          return () => stops++;
        },
      });
      let outcome;
      const comp = AsyncTracker.autorun(async () => {
        try {
          outcome = await collection.find().fetchAsync();
        } catch (error) {
          outcome = error;
        }
      });
      try {
        if (phase === 'live error') {
          events.next([{ _id: 'first' }]);
          await until(() => Array.isArray(outcome));
        }
        if (phase === 'pending stop') {
          comp.stop();
          await until(() => Array.isArray(outcome));
          assert.deepEqual(outcome, []);
        } else {
          const failed = new Error('listener failed');
          events.error(failed);
          await until(() => outcome === failed);
        }
        events.next([{ _id: 'late' }]);
        comp.stop();
        assert.equal(stops, 1);
      } finally {
        comp.stop();
      }
    }
  }
);

Tinytest.addAsync(
  'External sources - one shared read per scope and refresh',
  async () => {
    const { collection, source, stats } = fixture('shared');
    let revision = 0;
    source.read = () => {
      stats.reads++;
      return [{ _id: 'row', revision }];
    };
    const views = Array.from({ length: 100 }, () => []);
    const handles = views.map((view) =>
      AsyncTracker.autorun(async () => {
        const rows = await collection.find().share('public').fetchAsync();
        view.push(rows[0].revision);
        rows[0].revision = -1;
      })
    );
    try {
      await until(() => views.every((view) => view.length === 1));
      assert.equal(stats.reads, 1);
      assert.equal(stats.starts, 1);
      stats.notify();
      await until(() => stats.reads === 2);
      await new Promise((resolve) => setImmediate(resolve));
      assert.ok(views.every((view) => view.length === 1));
      revision++;
      stats.notify();
      await until(() => views.every((view) => view.at(-1) === 1));
      assert.equal(stats.reads, 3);
      assert.deepEqual(await collection.find().share('public').fetchAsync(), [
        { _id: 'row', revision: 1 },
      ]);
      assert.equal(stats.reads, 4);
    } finally {
      handles.forEach((comp) => comp.stop());
    }
    assert.equal(stats.stops, 1);
    assert.throws(() => collection.find().share(''), /scope/);
  }
);

Tinytest.addAsync(
  'External sources - scoped listeners retire independently and preserve sort key order',
  async () => {
    const listeners = [];
    const collection = new RemoteCollection('native', {
      read() {
        throw new Error('Unexpected one-shot read');
      },
      observe(selector, options, callbacks) {
        const listener = { ...callbacks, stopped: false };
        listeners.push(listener);
        listener.next([{ _id: 'query-' + listeners.length }]);
        return () => {
          listener.stopped = true;
        };
      },
    });
    const aFirst = { a: 1, b: -1 },
      bFirst = { b: -1, a: 1 };
    let tenant = 'tenant-a';
    const views = [[], [], [], []];
    const subscribe = (i, scope, sort) =>
      AsyncTracker.autorun(async () => {
        const rows = await collection
          .find({}, { sort })
          .share(scope())
          .fetchAsync();
        views[i].push(rows[0]._id);
      });
    const handles = [
      subscribe(0, () => tenant, aFirst),
      subscribe(1, () => 'tenant-a', aFirst),
      subscribe(2, () => 'tenant-b', aFirst),
      subscribe(3, () => tenant, bFirst),
    ];
    try {
      await until(() => views.every((view) => view.length));
      assert.deepEqual(
        views.map((view) => view[0]),
        ['query-1', 'query-1', 'query-2', 'query-3']
      );
      tenant = 'tenant-b';
      await handles[0].run();
      assert.equal(views[0].at(-1), 'query-2');
      handles[1].stop();
      assert.equal(listeners[0].stopped, true);
      listeners[0].next([{ _id: 'retired' }]);
      listeners[1].next([{ _id: 'live' }]);
      await until(
        () => views[0].at(-1) === 'live' && views[2].at(-1) === 'live'
      );
      assert.deepEqual(views[3], ['query-3']);
      assert.equal(listeners.length, 3);
    } finally {
      handles.forEach((comp) => comp.stop());
    }
    assert.ok(listeners.every((listener) => listener.stopped));
  }
);

Tinytest.addAsync(
  'External sources - shared refreshes are bounded, coalesced and cancellable',
  async () => {
    const gate = deferred(),
      reads = [],
      views = {};
    let notify,
      running = 0,
      peak = 0,
      revision = 0;
    const collection = new RemoteCollection(
      'bounded',
      {
        async read({ group }) {
          const value = revision;
          reads.push(group);
          peak = Math.max(peak, ++running);
          if (group === 'slow' && value === 0) await gate.promise;
          running--;
          return [{ _id: group, value }];
        },
        subscribe(signal) {
          notify = signal;
          return { ready: Promise.resolve(), stop() {} };
        },
      },
      { maxConcurrentReads: 2 }
    );
    const watch = (group) =>
      AsyncTracker.autorun(async () => {
        const rows = await collection.find({ group }).share(group).fetchAsync();
        if (rows.length) views[group] = rows[0].value;
      });
    const handles = ['slow', 'fast', 'queued', 'cancelled'].map(watch);
    try {
      handles[3].stop();
      await until(() => views.queued === 0);
      assert.equal(views.slow, undefined);
      revision++;
      notify();
      notify();
      notify();
      await until(() => views.fast === 1);
      gate.resolve();
      await until(() => views.slow === 1 && views.queued === 1);
      assert.equal(reads.filter((group) => group === 'slow').length, 2);
      assert.ok(!reads.includes('cancelled'));
      assert.equal(peak, 2);
    } finally {
      gate.resolve();
      handles.forEach((comp) => comp.stop());
    }
  }
);

// A returned cursor rejects inside DDP's cursor dispatch, after the publication
// callback has returned. Exercise that path separately from a caught fetchAsync().
const pendingChildren = new Map();
Meteor.publish('externalChildFailure', function (scope) {
  const parent = new ReactiveVarAsync(false);
  const revision = new ReactiveVarAsync(1);
  const state = { parent, revision };
  pendingChildren.set(scope, state);
  this.onStop(() => {
    pendingChildren.delete(scope);
  });
  const rows = new RemoteCollection('external_child_rows', {
    async read({ current, value }) {
      if (current) return [{ _id: scope, value }];
      return new Promise((resolve, reject) => {
        state.fail = () => reject(new Meteor.Error('external-read-failed'));
      });
    },
    subscribe() {
      return { ready: Promise.resolve(), stop() {} };
    },
  });
  this.autorun(() => {
    const current = parent.get();
    this.autorun(() => rows.find({ current, value: revision.get() }));
  });
  this.ready();
});
Meteor.methods({
  externalChildReading(scope) {
    return !!pendingChildren.get(scope)?.fail;
  },
  async externalChildSwitch(scope) {
    await pendingChildren.get(scope).parent.set(true);
  },
  async externalChildFail(scope) {
    const state = pendingChildren.get(scope);
    state.fail();
    if (state.parent.get()) await state.revision.set(2);
  },
});

Tinytest.addAsync(
  'External sources - stopping a shared consumer releases its pending first read',
  async () => {
    let next,
      stops = 0;
    const collection = new RemoteCollection('pending', {
      read() {
        return [];
      },
      observe(selector, options, callbacks) {
        next = callbacks.next;
        return () => {
          stops++;
        };
      },
    });
    const result = [];
    const subscribe = (id) =>
      AsyncTracker.autorun(async () => {
        result[id] = await collection.find().share('public').fetchAsync();
      });
    const first = subscribe(0),
      second = subscribe(1);
    try {
      first.stop();
      await until(() => !!result[0]);
      assert.deepEqual(result[0], []);
      assert.equal(result[1], undefined);
      assert.equal(stops, 0);
      next([{ _id: 'visible' }]);
      await until(() => !!result[1]);
      assert.deepEqual(result[1], [{ _id: 'visible' }]);
    } finally {
      first.stop();
      second.stop();
    }
    assert.equal(stops, 1);
  }
);

Tinytest.addAsync(
  'External sources - an isolated cursor never borrows a shared native snapshot',
  async () => {
    let opens = 0,
      stops = 0,
      rows;
    const collection = new RemoteCollection('mixed', {
      read() {
        return [];
      },
      observe(selector, options, { next }) {
        next([{ _id: String(++opens) }]);
        return () => {
          stops++;
        };
      },
    });
    const comp = AsyncTracker.autorun(async () => {
      const shared = await collection.find().share('public').fetchAsync();
      const isolated = await collection.find().fetchAsync();
      rows = [shared[0]._id, isolated[0]._id];
    });
    try {
      await until(() => !!rows);
      assert.deepEqual(rows, ['1', '2']);
      await comp.run();
      assert.equal(opens, 2);
    } finally {
      comp.stop();
    }
    assert.equal(stops, 2);
  }
);
