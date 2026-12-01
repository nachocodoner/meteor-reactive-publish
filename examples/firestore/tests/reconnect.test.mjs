import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import net from 'node:net';
import test from 'node:test';
import { Firestore } from '@google-cloud/firestore';
import { firestoreSource } from '../../../extensions/external-sources/firestore.js';
import { db } from '../server/database.mjs';

test('Firestore resumes a query after a write during a lost connection', async () => {
  // Only the reader goes through the proxy. The writer stays on the emulator.
  const emulator = process.env.FIRESTORE_EMULATOR_HOST;
  const target = new URL('http://' + emulator);
  const sockets = new Set();
  let online = true;
  const proxy = net.createServer((reader) => {
    if (!online) return reader.destroy();
    const upstream = net.connect(Number(target.port), target.hostname);
    for (const [socket, peer] of [
      [reader, upstream],
      [upstream, reader],
    ]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      socket.on('close', () => {
        sockets.delete(socket);
        peer.destroy();
      });
      socket.pipe(peer);
    }
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:' + proxy.address().port;
  const reader = new Firestore({ projectId: 'demo-reactive-publish' });
  process.env.FIRESTORE_EMULATOR_HOST = emulator;
  const ref = db.collection('reconnect-' + randomUUID()).doc('item');
  const source = firestoreSource({
    query: () => reader.collection(ref.parent.path),
    mapDocument: (doc) => ({ _id: doc.id, value: doc.get('value') }),
  });
  const events = new EventEmitter();
  const nextRows = () =>
    once(events, 'rows', { signal: AbortSignal.timeout(30000) });
  let stop;
  try {
    await ref.set({ value: 1 });
    const initial = nextRows();
    stop = source.observe(
      {},
      {},
      {
        next: (rows) => events.emit('rows', rows),
        error: (error) => events.emit('error', error),
      }
    );
    assert.deepEqual((await initial)[0], [{ _id: 'item', value: 1 }]);
    assert.ok(sockets.size > 0);
    online = false;
    for (const socket of sockets) socket.destroy();
    await ref.update({ value: 2 });
    const resumed = nextRows();
    online = true;
    assert.deepEqual((await resumed)[0], [{ _id: 'item', value: 2 }]);
  } finally {
    stop?.();
    try {
      await ref.delete();
    } finally {
      await Promise.all([reader.terminate(), db.terminate()]);
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
    }
  }
});
