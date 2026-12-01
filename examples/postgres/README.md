# Publish open tasks from PostgreSQL

This local Meteor app uses the two packages from this checkout. PostgreSQL stores the tasks. A statement trigger wakes the server publication after commit. The browser renders the three highest-priority open tasks from a named Minimongo collection. The Firestore example uses the same publication and client. [Adapter API, design and guarantees](../../extensions/external-sources/README.md) · [Firestore example](../firestore/README.md)

## Run

Install the Meteor CLI with access to release 3.6, Node 22 and Docker Compose. From the repository root run the following commands. The database binds to localhost on port 55432. The demo credentials apply to this disposable database.

```sh
cd examples/postgres
docker compose -p external-publication-demo up -d
npm ci
npm start
```

Open [the local app](http://127.0.0.1:3000). On a new demo database the first two tasks are “Inspect the publication” and “Edit a row with psql”. Docker initializes the table and seed rows from `schema.sql`. Opening the app starts the first reactive subscription, which installs the notification trigger automatically. The example derives local Atmosphere package links in a temporary directory on startup, and uses the committed Meteor and npm version locks. The source packages have no npm dependency on `pg`.

In a second terminal, from `examples/postgres`, edit the table directly. The new row appears first. Marking it done withdraws it while the subscription stays open.

```sh
db=$(docker compose -p external-publication-demo ps -q db)
docker exec "$db" psql -U demo -d demo -v ON_ERROR_STOP=1 -c \
  "INSERT INTO public.tasks(id, title, priority) VALUES ('outside', 'Written from psql', 100)
   ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, priority = EXCLUDED.priority, done = false"
docker exec "$db" psql -U demo -d demo -v ON_ERROR_STOP=1 -c \
  "UPDATE public.tasks SET done = true WHERE id = 'outside'"
```

To exercise the server-side collection API against the same app, run the shell example. It inserts a uniquely named task, updates its title, reads it back and removes it. The shell prints the updated document. The application registers a public, bounded read publication. It exposes no CRUD methods over DDP.

```sh
./crud.sh
```

For another database, apply `schema.sql` to an empty demo database as its owner and set `DATABASE_URL` in the server environment. For automatic first-time setup the listener login needs CREATE on the schema and TRIGGER on the table. After installation, a reader with schema access and SELECT can reuse it. If a migration owns an existing trigger, pass its channel to `postgresSource`. Grant writes only to the backend roles that require them. Normal writers automatically fire the trigger. Keep the listener connected to a session-capable PostgreSQL endpoint and read from a database that sees the notified commit. Reads from a lagging replica can miss that state.

Stop Meteor with Ctrl+C. To stop the example database, run `docker compose -p external-publication-demo stop`. The app uses Meteor's local Mongo process for framework services. Task data lives in PostgreSQL.

## Verify

From the repository root, install the normal package-test dependencies with `npm ci`. Chrome or Chromium must be available to Puppeteer. The browser test accepts `PUPPETEER_EXECUTABLE_PATH`. Start the example as above before running the browser check.

```sh
npm --prefix examples/postgres test
npm --prefix examples/postgres run test:browser
npm run test:ci -- --release 3.3.2
npm run test:ci -- --release 3.6
```

The PostgreSQL tests use disposable schemas. They verify automatic installation during concurrent startups, reuse in a read-only session, and compatibility with an explicitly configured channel. They also check read filters, deterministic limits, CRUD, nulls, rollback, and a committed write during a real listener disconnect. The browser test drives an independent SQL session and verifies inserts, changed fields, deletes, filter entry and exit, top-three backfill, and overlapping DDP subscription lifetimes. Run it against a dedicated seeded demo. It checks that the last browser releases the server listener. Set `APP_URL` when starting Meteor on another port.

Run the companion's Tinytests from the repository root.

```sh
npm --prefix examples/postgres run test:contract -- --release 3.3.2
npm --prefix examples/postgres run test:contract -- --release 3.6
```

These tests exercise listener sharing, replacement of dependencies, invalidation during a read, stopping while a read is pending, registration failure, and read-only sources. They also cover sources that deliver native query snapshots, including independent consumers, changed queries and terminal listener errors. A browser Tinytest returns native Mongo and external cursors together in one autorun and changes its selector using subscription metadata. It checks removal of an obsolete field, an explicit null and cleanup of both collections. The core suites exercise the base package independently.

The local reference run used PostgreSQL 17.12, node-postgres 8.23.1 and headless Chrome. The compiled example's source hashes matched the companion package in this checkout.

| Verification | Result |
| --- | --- |
| Base package client and server suite | 182 passed on Meteor 3.3.2 and 182 on 3.6 |
| Companion package contract and mixed Mongo/external publication | 9 passed on each release |
| PostgreSQL automatic setup, migration-managed channel, CRUD, rollback and resnapshot | Passed against PostgreSQL 17.12 |
| SQL writes from a separate process through DDP to browser Minimongo | Passed on Meteor 3.6 |
| Server-side CRUD via the Meteor shell | Returned the updated task and removed its test row |

These are functional checks. Production-scale query load, silent network partitions and logical replication remain outside the experiment.
