import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { firestoreSource } from '../../../extensions/external-sources/firestore.js';
import { db } from '../server/database.mjs';

test('Firestore delivers initial and live rows via one native listener and zero get calls', async () => {
  const ref = db.collection('probe-' + randomUUID()).doc('item');
  const native = ref.parent.where('visible', '==', true);
  let reads = 0,
    listens = 0,
    stops = 0;
  // Count calls at the SDK boundary while using the real emulator for both paths.
  const source = firestoreSource({
    query: () => ({
      get() {
        reads++;
        return native.get();
      },
      onSnapshot(next, error) {
        listens++;
        const stop = native.onSnapshot(next, error);
        return () => {
          stops++;
          stop();
        };
      },
    }),
    mapDocument: (doc) => ({ _id: doc.id, value: doc.get('value') }),
  });
  const events = new EventEmitter();
  const nextRows = () =>
    once(events, 'rows', { signal: AbortSignal.timeout(10000) });
  let stop;
  try {
    await ref.set({ visible: true, value: 1 });
    const first = nextRows();
    stop = source.observe(
      {},
      {},
      {
        next: (rows) => events.emit('rows', rows),
        error: (failure) => events.emit('error', failure),
      }
    );
    assert.deepEqual((await first)[0], [{ _id: 'item', value: 1 }]);
    const changed = nextRows();
    await ref.update({ value: 2 });
    assert.deepEqual((await changed)[0], [{ _id: 'item', value: 2 }]);
    const removed = nextRows();
    await ref.update({ visible: false });
    assert.deepEqual((await removed)[0], []);
    assert.deepEqual({ reads, listens }, { reads: 0, listens: 1 });
    stop();
    stop = undefined;
    assert.equal(stops, 1);
    assert.deepEqual(await source.read({}, {}), []);
    assert.equal(reads, 1);
  } finally {
    stop?.();
    try {
      await ref.delete();
    } finally {
      await db.terminate();
    }
  }
});
