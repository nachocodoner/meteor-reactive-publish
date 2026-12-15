import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { postgresAdapter } from '../../../lib/ExternalSources/postgres.js';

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
    await external.query(sql.replaceAll('public.', schema + '.'));
    await external.query(
      'ALTER TABLE ' + schema + '.tasks ADD COLUMN note text'
    );
    const source = postgresAdapter({
      pool,
      schema,
      table: 'tasks',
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
    listener = source.subscribe(() => {
      source.read({ done: false }, { sort: { priority: -1 }, limit: 1 }).then(
        (rows) => snapshots.push(rows),
        (error) => {
          snapshotError = error;
        }
      );
    });
    await listener.ready;
    assert.equal((await source.read())[0]._id, 'first');

    // Check rollback before a committed write can leave a notification pending.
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

test('automatic setup is concurrent, persistent and compatible with a migration-owned channel', async () => {
  const schema = 'setup_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool(config);
  const admin = new pg.Client(config);
  const handles = [];
  const source = (options = {}, readOnly = false) =>
    postgresAdapter({
      pool,
      schema,
      table: 'items',
      columns: ['label'],
      createClient: () =>
        new pg.Client(
          readOnly
            ? { ...config, options: '-c default_transaction_read_only=on' }
            : config
        ),
      ...options,
    });
  const watch = (adapter, notify = () => {}) => {
    const handle = adapter.subscribe(notify);
    handles.push(handle);
    return handle.ready;
  };
  const names = async () =>
    (
      await admin.query(
        'SELECT tgname FROM pg_catalog.pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname',
        [schema + '.items']
      )
    ).rows.map((row) => row.tgname);
  try {
    await admin.connect();
    await admin.query('CREATE SCHEMA ' + schema);
    await admin.query(
      'CREATE TABLE ' + schema + '.items (id text PRIMARY KEY, label text)'
    );
    assert.deepEqual(await names(), []);
    await assert.rejects(watch(source({}, true)), /Provision once/);
    assert.deepEqual(await names(), []);
    let first = 0,
      second = 0;
    await Promise.all([
      watch(source(), () => first++),
      watch(source(), () => second++),
    ]);
    const installed = await names();
    assert.equal(installed.length, 1);
    await admin.query(
      'INSERT INTO ' + schema + ".items VALUES ('one', 'outside')"
    );
    await until(() => first === 1 && second === 1);
    for (const handle of handles.splice(0)) handle.stop();

    // A read-only session can reuse an existing installation without DDL.
    await watch(source({}, true));
    assert.deepEqual(await names(), installed);
    await admin.query(
      'ALTER TABLE ' + schema + '.items DISABLE TRIGGER ' + installed[0]
    );
    await assert.rejects(watch(source()), /Conflicting or disabled/);

    // A migration can own a different trigger and channel entirely.
    const manual = schema + '_custom';
    await admin.query(`CREATE FUNCTION ${schema}.custom_notify() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN PERFORM pg_notify('${manual}', ''); RETURN NULL; END; $$`);
    await admin.query(`CREATE TRIGGER custom_notify AFTER INSERT ON ${schema}.items
      FOR EACH STATEMENT EXECUTE FUNCTION ${schema}.custom_notify()`);
    const before = await names();
    let changes = 0;
    await watch(source({ channel: manual }, true), () => changes++);
    await admin.query(
      'INSERT INTO ' + schema + ".items VALUES ('two', 'outside')"
    );
    await until(() => changes === 1);
    assert.deepEqual(await names(), before);
  } finally {
    for (const handle of handles) handle.stop();
    try {
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally {
      await Promise.all([admin.end(), pool.end()]);
    }
  }
});

test('indexed primary-key read and mixed null filters on a populated table', async () => {
  const client = new pg.Client(config);
  await client.connect();
  let plan;
  try {
    await client.query(
      'CREATE TEMP TABLE lookup (id text PRIMARY KEY, label text)'
    );
    await client.query(
      'INSERT INTO lookup SELECT i::text, NULL FROM generate_series(1,100000) i'
    );
    await client.query('ANALYZE lookup');
    const source = postgresAdapter({
      schema: 'pg_temp',
      table: 'lookup',
      columns: ['label'],
      createClient: () => new pg.Client(config),
      pool: {
        async query(sql, params) {
          const explained = await client.query(
            'EXPLAIN (FORMAT JSON) ' + sql,
            params
          );
          plan = explained.rows[0]['QUERY PLAN'][0].Plan;
          return client.query(sql, params);
        },
      },
    });
    assert.deepEqual(
      await source.read({ label: null, _id: '70000' }, { limit: 1 }),
      [{ _id: '70000', label: null }]
    );
    assert.match(JSON.stringify(plan), /"Index Cond":.*id/);
    await assert.rejects(source.read({ _id: null }), /primary key/);
  } finally {
    await client.end();
  }
});
