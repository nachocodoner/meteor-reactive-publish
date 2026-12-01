import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { postgresSource } from '../../../extensions/external-sources/postgres.js';

const config = {
  connectionString:
    process.env.DATABASE_URL ||
    'postgresql://demo:local-demo@127.0.0.1:55432/demo',
  connectionTimeoutMillis: 5000,
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate) {
  const end = Date.now() + 5000;
  while (!(await predicate())) {
    if (Date.now() > end) throw new Error('PostgreSQL event missing');
    await wait(10);
  }
}

test('real PostgreSQL CRUD, commit visibility and resnapshot after a missed notification', async () => {
  const schema = 'probe_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool(config);
  const external = new pg.Client(config);
  const clients = [];
  let listener, releaseReconnect;
  const gate = new Promise((resolve) => {
    releaseReconnect = resolve;
  });
  try {
    await external.connect();
    await external.query('CREATE SCHEMA ' + schema);
    const sql = await readFile(
      new URL('../schema.sql', import.meta.url),
      'utf8'
    );
    await external.query(
      sql
        .replaceAll('public.', schema + '.')
        .replaceAll('tasks_changed', schema)
    );
    await external.query(
      'ALTER TABLE ' + schema + '.tasks ADD COLUMN note text'
    );
    const source = postgresSource({
      pool,
      schema,
      table: 'tasks',
      channel: schema,
      columns: ['title', 'done', 'priority', 'note'],
      createClient() {
        const client = new pg.Client(config);
        if (clients.length) {
          const connect = client.connect.bind(client);
          client.connect = async () => {
            await gate;
            return connect();
          };
        }
        clients.push(client);
        return client;
      },
    });
    const snapshots = [];
    let snapshotError;
    listener = source.watch(() => {
      source.read({ done: false }, { sort: { priority: -1 }, limit: 1 }).then(
        (rows) => snapshots.push(rows),
        (error) => {
          snapshotError = error;
        }
      );
    });
    await listener.ready;
    assert.equal((await source.read())[0]._id, 'first');
    const quoted = "Today's task";
    assert.equal(
      await source.insert({ _id: 'test', title: quoted, priority: 100 }),
      'test'
    );
    await until(() => snapshots.at(-1)?.[0]?.title === quoted);
    assert.deepEqual(
      (await source.read({ note: null, title: quoted })).map((row) => row._id),
      ['test']
    );
    assert.equal(await source.update('test', { title: 'patched' }), 1);
    assert.equal(await source.update('missing', { priority: 0 }), 0);
    await until(() => snapshots.at(-1)?.[0]?.title === 'patched');
    assert.equal(await source.remove('test'), 1);
    await until(() => snapshots.at(-1)?.[0]?._id === 'first');

    const before = snapshots.length;
    await external.query('BEGIN');
    await external.query(
      'UPDATE ' + schema + ".tasks SET title='invisible' WHERE id='first'"
    );
    await external.query('ROLLBACK');
    await wait(100);
    assert.equal(snapshots.length, before);
    assert.equal(
      (await source.read({ _id: 'first' }))[0].title,
      'Inspect the publication'
    );

    // End the actual listener session; write while the replacement cannot connect.
    await clients[0].end();
    await until(() => clients.length === 2);
    let activeAgain = false;
    const registration = listener.ready.then(() => {
      activeAgain = true;
    });
    await external.query(
      'UPDATE ' + schema + ".tasks SET title='changed offline' WHERE id='first'"
    );
    assert.equal(activeAgain, false);
    releaseReconnect();
    await registration;
    await until(() => snapshots.at(-1)?.[0]?.title === 'changed offline');
    assert.equal(snapshotError, undefined);
    await assert.rejects(source.read({ invalid: 1 }), /Unsupported/);
    await assert.rejects(source.read({ title: { $ne: 'x' } }), /Expected/);
    await assert.rejects(source.read({}, { skip: 1 }), /Unsupported/);
    await assert.rejects(source.update('first', { _id: 'new' }), /immutable/);
  } finally {
    releaseReconnect();
    listener?.stop();
    try {
      await external.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally {
      await Promise.all([external.end(), pool.end()]);
    }
  }
});
