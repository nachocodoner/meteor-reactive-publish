import { createHash } from 'node:crypto';

function identifier(value) {
  if (
    typeof value !== 'string' ||
    !/^[a-z][a-z0-9_]{0,62}$/.test(value) ||
    value in Object.prototype
  )
    throw new TypeError(
      'Expected a lowercase PostgreSQL identifier of at most 63 bytes'
    );
  return '"' + value + '"';
}

function entries(value) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype)
    throw new TypeError('Expected a plain object');
  return Object.entries(value);
}

function scalar(value) {
  if (
    value !== null &&
    typeof value !== 'string' &&
    typeof value !== 'boolean' &&
    !Number.isSafeInteger(value)
  )
    throw new TypeError('Expected text, a boolean, a safe integer or null');
  return value;
}

function primaryKey(value) {
  if (typeof value !== 'string' || !value || value in Object.prototype)
    throw new TypeError('Expected a nonempty safe text primary key');
  return value;
}

// A fresh dedicated pg.Client for every connection attempt. Queries use a
// separate pool, so a checked-out listener cannot starve the first SELECT.
function watchChannel(createClient, channel, invalidate, prepare) {
  let client,
    timer,
    stopped = false,
    hasListened = false,
    delay = 100;
  let resolveReady, rejectReady;
  const waitForListen = () =>
    new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
  let ready = waitForListen();

  function disconnect() {
    const current = client;
    client = undefined;
    if (current) void current.end().catch(() => {});
  }

  async function connect() {
    let current;
    let active = false;
    const lost = (error) => {
      if (client !== current || stopped) return;
      disconnect();
      if (!hasListened) {
        rejectReady(error || new Error('PostgreSQL closed before LISTEN'));
        return;
      }
      if (active) ready = waitForListen();
      clearTimeout(timer);
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 5000);
    };
    try {
      current = createClient();
      client = current;
      current.on('error', lost);
      current.once('end', lost);
      current.on('notification', (message) => {
        if (client === current && message.channel === channel) invalidate();
      });
      await current.connect();
      if (client !== current) return;
      if (prepare) await prepare(current);
      if (client !== current) return;
      await current.query('LISTEN ' + identifier(channel));
      if (client !== current) return;
      delay = 100;
      active = true;
      resolveReady();
      if (hasListened) invalidate();
      hasListened = true;
    } catch (error) {
      lost(error);
    }
  }

  void connect();
  return {
    get ready() {
      return ready;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      disconnect();
      resolveReady();
    },
  };
}

// PostgreSQL has no CREATE CHANNEL. The trigger sends to the same stable
// name that every application instance derives from the qualified table.
async function installNotifications(client, relation, schema, channel) {
  const name = identifier(channel);
  const fn = identifier(schema) + '.' + name;
  const body = `BEGIN PERFORM pg_catalog.pg_notify('${channel}', ''); RETURN NULL; END;`;
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    // A second process can see the first installation after the lock releases.
    await client.query(
      'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
      [channel]
    );
    // pg_trigger.tgtype combines INSERT (4), DELETE (8), UPDATE (16)
    // and TRUNCATE (32). AFTER and FOR EACH STATEMENT contribute zero.
    const {
      rows: [state],
    } = await client.query(
      `SELECT p.oid IS NOT NULL AS has_function,
              (p.prosrc = $4 AND NOT p.prosecdef AND p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype
               AND p.prolang = (SELECT oid FROM pg_catalog.pg_language WHERE lanname = 'plpgsql')) AS managed_function,
              t.tgname AS trigger,
              (t.tgfoid = p.oid AND t.tgenabled IN ('O', 'A')
               AND t.tgtype = 60 AND t.tgqual IS NULL AND t.tgnargs = 0
               AND NOT t.tgisinternal) AS managed_trigger
       FROM (SELECT pg_catalog.to_regprocedure($1) AS fn, $2::pg_catalog.regclass AS rel) r
       LEFT JOIN pg_catalog.pg_proc p ON p.oid = r.fn
       LEFT JOIN pg_catalog.pg_trigger t ON t.tgrelid = r.rel AND t.tgname = $3`,
      [fn + '()', relation, channel, body]
    );
    if (
      (state.has_function && !state.managed_function) ||
      (state.trigger && !state.managed_trigger)
    )
      throw new Error(
        'Conflicting or disabled PostgreSQL notification objects on ' + relation
      );
    if (!state.has_function)
      await client.query(
        `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$${body}$$`
      );
    if (!state.trigger) {
      await client.query(`CREATE TRIGGER ${name} AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE
        ON ${relation} FOR EACH STATEMENT EXECUTE FUNCTION ${fn}()`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '42501' || error.code === '25006')
      throw new Error(
        'PostgreSQL notification setup for ' +
          relation +
          ' requires CREATE on the schema and TRIGGER on the table. Provision once with those privileges or supply a migration-managed channel.',
        { cause: error }
      );
    throw error;
  }
}

export function postgresSource({
  pool,
  createClient,
  table,
  columns,
  channel,
  schema = 'public',
}) {
  if (typeof pool?.query !== 'function' || typeof createClient !== 'function')
    throw new TypeError(
      'Provide a pg.Pool and a factory for a dedicated pg.Client'
    );
  const relation = identifier(schema) + '.' + identifier(table);
  const automatic = channel === undefined;
  if (automatic)
    channel =
      'rp_notify_' +
      createHash('sha256').update(relation).digest('hex').slice(0, 32);
  identifier(channel);
  if (
    !Array.isArray(columns) ||
    !columns.length ||
    columns.includes('id') ||
    new Set(columns).size !== columns.length
  )
    throw new TypeError(
      'Provide distinct published columns, excluding the id column'
    );
  const fields = new Map(columns.map((key) => [key, identifier(key)]));
  const select = ['"id"', ...fields.values()].join(', ');
  const column = (key) => {
    if (key === '_id') return '"id"';
    if (!fields.has(key))
      throw new Error('Unsupported PostgreSQL column: ' + key);
    return fields.get(key);
  };

  function writable(values) {
    return entries(values).map(([key, value]) => {
      if (key === '_id') throw new Error('The primary key is immutable');
      return [column(key), scalar(value)];
    });
  }

  return {
    watch: (invalidate) =>
      watchChannel(
        createClient,
        channel,
        invalidate,
        automatic
          ? (client) => installNotifications(client, relation, schema, channel)
          : undefined
      ),
    async read(selector = {}, options = {}) {
      for (const [key] of entries(options))
        if (key !== 'sort' && key !== 'limit')
          throw new Error('Unsupported query option: ' + key);
      const params = [];
      const bind = (value) => '$' + params.push(value);
      const where = entries(selector).map(([key, value]) => {
        const name = column(key);
        const checked = key === '_id' ? primaryKey(value) : scalar(value);
        return checked === null
          ? name + ' IS NULL'
          : name + ' = ' + bind(checked);
      });
      const sort = entries(options.sort === undefined ? {} : options.sort).map(
        ([key, direction]) => {
          if (direction !== 1 && direction !== -1)
            throw new Error('Sort direction must be 1 or -1');
          return column(key) + (direction === 1 ? ' ASC' : ' DESC');
        }
      );
      if (!Object.hasOwn(options.sort || {}, '_id')) sort.push('"id" ASC');
      let sql = 'SELECT ' + select + ' FROM ' + relation;
      if (where.length) sql += ' WHERE ' + where.join(' AND ');
      sql += ' ORDER BY ' + sort.join(', ');
      if (options.limit !== undefined) {
        if (!Number.isSafeInteger(options.limit) || options.limit < 0)
          throw new TypeError('Expected a nonnegative integer limit');
        sql += ' LIMIT ' + bind(options.limit);
      }
      const { rows } = await pool.query(sql, params);
      return rows.map(({ id, ...values }) => {
        for (const value of Object.values(values)) scalar(value);
        return { _id: primaryKey(id), ...values };
      });
    },
    async insert(document) {
      entries(document);
      const { _id, ...values } = document;
      const pairs = [['"id"', primaryKey(_id)], ...writable(values)];
      const names = pairs.map(([key]) => key);
      const placeholders = pairs.map((_, index) => '$' + (index + 1));
      await pool.query(
        'INSERT INTO ' +
          relation +
          ' (' +
          names.join(', ') +
          ') VALUES (' +
          placeholders.join(', ') +
          ')',
        pairs.map(([, value]) => value)
      );
      return _id;
    },
    async update(id, values) {
      const pairs = writable(values);
      if (!pairs.length)
        throw new Error('Expected at least one field to update');
      const set = pairs.map(([key], index) => key + ' = $' + (index + 2));
      const result = await pool.query(
        'UPDATE ' + relation + ' SET ' + set.join(', ') + ' WHERE "id" = $1',
        [primaryKey(id), ...pairs.map(([, value]) => value)]
      );
      return result.rowCount;
    },
    async remove(id) {
      const result = await pool.query(
        'DELETE FROM ' + relation + ' WHERE "id" = $1',
        [primaryKey(id)]
      );
      return result.rowCount;
    },
  };
}
