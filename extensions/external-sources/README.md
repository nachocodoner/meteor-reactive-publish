# Remote Collections

A Remote Collection publishes documents from a source your server can read and observe. The v2 beta exports the server-side `ExternalCollection` class and the adapters `postgresSource` and `firestoreSource` from `meteor/nachocodoner:reactive-publish/external`. Install the driver your application uses. Existing checkouts using the experimental companion package can import the same implementations through its re-exports.

- [Publish PostgreSQL tasks and consume them in Minimongo](../../README.md#publish-open-tasks-from-postgresql)
- [Write a read-only adapter](#write-a-read-only-adapter) · [Source contract](#source-contract-and-guarantees) · [Share an authorized query](#sharing-an-authorized-query)
- [PostgreSQL operations](#postgresql-operation-inventory) · [Firestore query subscriptions](#firestore-query-subscriptions) · [REST APIs and webhooks](#extending-to-an-api-or-webhook)
- [Cost and evolution](#cost-and-evolution) · [Design decisions](#starting-point-and-design-decision) · [Beta API review](#beta-api-review)

## Write a read-only adapter

Suppose a service tells you “the task list changed” and lets you read the current list. Implement `read` to return the documents and `watch` to attach that signal. A local event emitter is enough to try the whole cycle. This example publishes one public task until you mark it complete in the server shell.

Use a Meteor 3 app with separate server and client entry points. For this unreleased beta, link the checkout under the app's `packages/` directory and add the main package. Run these commands in the app directory, substituting the path to your checkout. The PostgreSQL, Firestore and Gitea example runners already select the local package for you.

```sh
mkdir -p packages
ln -s /absolute/path/to/meteor-reactive-publish packages/reactive-publish
meteor add nachocodoner:reactive-publish shell-server
```

Put this in `server/main.js` in the example app. The feed exposes a single list, so it accepts an empty selector and options. The emitter represents the upstream service. Exporting it here lets you check its listener count in development.

```javascript
import { EventEmitter } from 'node:events';
import { Meteor } from 'meteor/meteor';
import { ExternalCollection } from 'meteor/nachocodoner:reactive-publish/external';

export const changes = new EventEmitter();
let done = false;

export function setDone(value) {
  done = value;
  changes.emit('tasks');
}

const Tasks = new ExternalCollection('external_tasks', {
  read(selector, options) {
    if (Object.keys(selector).length || Object.keys(options).length) {
      throw new Error('This feed supports only find()');
    }
    return done ? [] : [{ _id: 'first', title: 'Review the draft', priority: 1 }];
  },
  watch(invalidate) {
    changes.on('tasks', invalidate);
    return {
      ready: Promise.resolve(),
      stop() { changes.off('tasks', invalidate); },
    };
  },
});

Meteor.publishReactive('tasks.open', () => Tasks.find());
```

1. Use the client block from the PostgreSQL walkthrough as `client/main.js` and start the app with `meteor`. The two examples deliberately use the same publication and collection names. Run them in separate apps. Open one browser tab and look for `['Review the draft']` in its console. [Client code](../../README.md#publish-open-tasks-from-postgresql)
2. From the app directory in another terminal, run `meteor shell`. Enter `const { setDone, changes } = require('/server/main.js')`. Once the browser subscription is ready, `changes.listenerCount('tasks')` returns `1`.
3. Enter `setDone(true)`. The adapter signals after changing its state. Reactive Publish reruns the publication, reads an empty list and removes the task from Minimongo. The browser logs `[]`. Enter `setDone(false)` and the title reappears.
4. Close the tab. Once Meteor stops the subscription, `changes.listenerCount('tasks')` returns `0`. The next subscriber attaches a listener and reads the current state.

`Meteor.publishReactive` wraps its callback in one publication autorun. A second publication can read the same source to supply a badge. Add this to the server example above.

```javascript
Meteor.publishReactive('tasks.openCount', async function () {
  const rows = await Tasks.find().fetchAsync();
  await this.setData('openCount', rows.length);
  this.ready();
});
```

A client subscribing to `tasks.openCount` reads the value with `await sub.data('openCount')`. Return a cursor when the client needs documents it can query, sort or observe individually. For a service that already supplies a single value, its callback can call `setData` directly. [Derived subscription data](../../README.md#reactive-derived-data-publish)

## Source contract and guarantees

Create `new ExternalCollection(name, source[, options])` on the server. The name is a nonempty string identifying the DDP collection and must match the client's named `Mongo.Collection`. Choose a separate name for each identity namespace. A source must implement `read` and at least one of the two change protocols below. The package exports the TypeScript type `ExternalSource<T>` from the same server module. [Declarations](../../external.d.ts) · [Cursor implementation](../../lib/ExternalSources/ExternalCollection.js)

| Source method | What the adapter supplies | How Reactive Publish uses it |
| --- | --- | --- |
| `read(selector, options)` | An array of documents or a promise for the complete current query result, including order and limit. An empty result is `[]`. Validate the selector and options your source accepts. | `find()` defaults both arguments to `{}`. Outside a computation, `fetchAsync()` calls `read` once. Inside an autorun, a signal-based source is read after its listener is ready. |
| `watch(invalidate)` | Attach a collection-wide signal. **Synchronously** return `{ ready: Promise, stop() }`. Resolve `ready` when listening is effective or reject on registration failure. After a committed change is readable, call `invalidate()`. | The first reactive consumer opens the listener before reading. The last releases it. By default a signal reruns each dependent computation, which reads its query again even if its rows turn out to be equal. |
| `observe(selector, options, { next, error })` | Subscribe to **this query** and synchronously return its unsubscribe function. Call `next(rows)` with the full initial window (including an empty window), then with each new complete window. Report terminal failure with `error(cause)`. | When available, `observe` takes precedence for reactive reads. The initial result comes from `next`. A changed snapshot invalidates dependents, an EJSON-equal snapshot skips the rerun, and each reader gets a copy. `read` remains required for one-shot access. |
| `insert(doc)`, `update(id, fields)`, `remove(id)` | Each operation is optional and may return a value or a promise. Omit all three for a read-only source. Arrange for successful commits, including external writes, to reach your change mechanism. | Server methods `insertAsync`, `updateAsync` and `removeAsync` forward the result or rejection. A missing update rejects with `Source does not support update`. Publication refreshes come through the source’s change protocol. Exposing a client mutation requires a separate Meteor method. |

**Documents.** Return plain objects with EJSON-compatible values. Each row needs its own stable, nonempty string `_id`, unique within the result. Collection names, IDs and top-level field names reserve names on `Object.prototype`. Top-level field names must be nonempty and cannot start with `$` or contain `.`. A top-level `undefined` value is rejected. Omit a field to withdraw it from this publication, use `null` to publish an explicit null, and omit a row to withdraw that ID. Under Meteor's default merge strategy another subscription may still own the document or field.

**Dependencies and readiness.** Constructing an external cursor opens no listener and registers no dependency, even with the Mongo-specific `cursorDependencies: 'onFind'` option. Returning the cursor from `this.autorun` or `Meteor.publishReactive`, or awaiting its `fetchAsync()` there, registers a dependency before the asynchronous result arrives. Return the cursor to publish documents and wait for initial delivery. Use `fetchAsync()` to consume the rows in your own calculation. Returning an external cursor directly from a plain `Meteor.publish` handler raises an error asking for a publication autorun. Re-reading the same native query within one computation reuses its listener. On rerun, dependencies follow the new selector and the computation releases obsolete listeners after the run. [Mixed Mongo and external publication tests](./mixed.tests.js)

**Errors, gaps and cleanup.** A thrown or rejected read, rejected registration, invalid snapshot or terminal observer error reaches the active reactive read. An unhandled failure in a publication can stop its subscription. A stopped computation discards late results and errors. The adapter owns reconnection. After a gap, establish the listener again and invalidate, or emit a fresh complete snapshot. Signals during a read can coalesce into a later pass. After changes settle and a refresh succeeds, the client sees the current result. It can skip intermediate states.

Make cleanup callable as soon as registration starts. A `watch` handle must settle a pending `ready` on stop and release timers, sockets and listeners, including handles that finish registering late. For `observe`, unsubscribe must work before the first `next`. The package calls cleanup on release and ignores late callbacks. It does not await asynchronous teardown. Adapters using asynchronous teardown must handle its errors. [Lifecycle and error tests](./external.tests.js)

## Sharing an authorized query

Use `find(selector, options).share(scope)` when the selected rows and their public fields are safe for every subscriber in that scope. Authorize the subscription first and include all row restrictions in the query. A scope is a trusted, nonempty string supplied by the server. It identifies readers allowed to reuse a result and grants no permissions itself. Use `'public'` for public data. For tenant data, verify membership reactively, include the tenant in the selector, and include every visibility distinction in the query or scope. Leave user-dependent sources isolated if their inputs cannot express that distinction. Shared reads run detached from the first subscriber's publication context.

`share(scope)` returns a new cursor. One collection instance in one process shares only matching scopes and exact EJSON selectors and options, including sort-key order. A shared `watch` query reads once for initial subscribers and refreshes once per coalesced signal. A shared `observe` query opens one native listener. Each consumer gets a copy of the snapshot and owns its own DDP publication. A changed result schedules each dependent autorun independently. An equal result skips those reruns. Switching queries or stopping the last consumer drops the cached rows and detaches the listener. A `fetchAsync()` outside a computation always makes a fresh one-shot read.

The optional third constructor argument, e.g. `new ExternalCollection(name, source, { maxConcurrentReads: 4 })`, limits concurrent shared signal-based reads on that instance. The default is eight, including initial reads. Each query has at most one running read and one pending refresh. Choose the limit against the database pool or API quota. An in-flight read occupies a slot until the driver settles, even if its last subscriber leaves. Set a source-side statement or request timeout when reads can hang. Native SDK subscriptions and isolated reads retain their own scheduling.

## PostgreSQL notification setup

Omit the `channel` option for automatic setup. The first reactive consumer derives a stable channel from the schema and table, installs a trigger function and an AFTER statement trigger in one transaction, then issues `LISTEN` before reading the initial snapshot. PostgreSQL fires the trigger on every qualifying statement and sends notifications at commit. A one-shot read outside an autorun only reads the table.

The first installation needs a listener login with `CREATE` on the schema and `TRIGGER` on the table, in addition to normal schema access. Multiple Meteor processes starting together reuse one installation. The database objects persist when the app stops. Subsequent consumers verify and reuse them, including with a read-only login. The installer reports a conflict if an existing object under its generated name is incompatible or the trigger has been disabled. [PostgreSQL trigger privileges](https://www.postgresql.org/docs/17/sql-createtrigger.html)

If migrations already install a trigger, pass its channel name, for example `channel: 'tasks_changed'`. The adapter then issues `LISTEN` directly and leaves setup to the migration. Keep this option for a deployment using the original demo trigger if you want to reuse it.

## PostgreSQL operation inventory

| Operation | Supported behavior |
| --- | --- |
| `find(selector, options)`, `cursor.fetchAsync()` | One schema-qualified table. Equality on allowed columns and `_id`, joined with AND. SQL null matches null. Sort directions are `1` or `-1`. A nonnegative integer limit includes zero. Primary key ascending breaks ties and supplies the default order. |
| Returning a cursor or cursor array | Returned external and Mongo cursors can coexist under different DDP names. The existing duplicate collection-name rule applies within a publication. Separate subscriptions may overlap under the default Meteor merge strategy. Set a local Minimongo sort to display a window in order. PostgreSQL collation and null ordering can differ from the client's sort. |
| `insertAsync(doc)` | Requires an explicit string `_id`. Returns that ID. The SQL schema owns defaults, constraints and nullability. |
| `updateAsync(id, fields)`, `removeAsync(id)` | Single primary key. Update patches the listed fields, preserves the others and rejects an empty patch or a primary-key change. Both return the affected-row count, including zero. |
| Projections and types | The configured columns are the publishable field allowlist. Text primary key `id` maps to `_id` without numeric coercion. Supported field values are strings, booleans, safe integers and SQL null. Supply a custom source for composite keys, date/decimal conversion, joins or a different public schema. |
| Other Meteor operations | This facade has no sync reads/writes, `findOneAsync`, `countAsync`, raw Mongo collection, Mongo modifiers/operators, offsets, upsert, multi-update, per-query projection, ordered observe callbacks, or client mutations. Unsupported query keys/options and omitted write capabilities raise errors. Use the application's own `pg` client for native SQL. |

For example, `await Tasks.updateAsync('first', { done: true })` patches one row and returns the affected-row count. Both adapter writes and direct SQL writes fire the table trigger. The demo's Meteor shell script inserts a task, updates its title, reads it back and removes it. [Run the CRUD example](../../examples/postgres/crud.sh)

The PostgreSQL adapter parameterizes all values, including limits, and accepts lowercase identifiers from server configuration (up to 63 ASCII characters, starting with a letter, followed by letters, digits or underscores). The application chooses authorized predicates in its publication using trusted information such as `this.userId`. Reject unauthorized access before returning a cursor. Keep credentials, the pool and CRUD on the server. If exposing a Meteor method, authenticate it and authorize that row and operation independently. The example has public read access and includes zero DDP write methods. [Parameterized queries and identifiers](https://node-postgres.com/features/queries)

An established listener retries after driver `error` or `end`, with delays from 100 ms to 5 s. It registers `LISTEN` again and invalidates so current queries see commits missed during the gap. A silent network failure can take longer to detect. The last consumer releases the listening connection and reconnect timer. [node-postgres client events](https://node-postgres.com/apis/client) · [Real disconnect test](../../examples/postgres/tests/postgres.test.mjs)

## Firestore query subscriptions

`firestoreSource({ query, mapDocument })` accepts a server-side function that builds a native Firestore query from the allowed selector and options. The application chooses the query vocabulary and maps each document to public EJSON fields with a stable `_id`. The demo accepts a boolean `done` filter, descending priority and a limit of 1 to 10. Document ID breaks ties. Map SDK-specific values such as timestamps or references explicitly. This adapter is read-only. The example writes from a separate process using the native SDK. [Example query and projection](../../examples/firestore/server/main.js)

The Node SDK's `Query.onSnapshot` supplies both the initial result and later results, including changes in membership of a limited window. The adapter forwards `snapshot.docs` in query order. Each changed result can rerun its autorun without an additional `Query.get()`. An ordinary one-shot `fetchAsync()` calls `get()` once. The SDK manages the transport. In the emulator test, the original listener receives an update committed while its TCP connection was down. If the SDK reports a terminal listener error, a fresh subscription is required. [Reconnect test](../../examples/firestore/tests/reconnect.test.mjs) · [Firestore query API](https://docs.cloud.google.com/nodejs/docs/reference/firestore/latest/firestore/query) · [Listener lifecycle and errors](https://firebase.google.com/docs/firestore/query-data/listen)

## Extending to an API or webhook

A verified webhook, SDK callback, SSE message or WebSocket message can wake the same autorun. Choose the source contract based on what the provider delivers. The runnable Gitea example uses an issue webhook and a bounded REST read. [Try the local example](../../examples/gitea/README.md)

| What the service provides | How to connect it |
| --- | --- |
| A readable snapshot and a change signal | Implement `read` and `watch(invalidate)`. Call `invalidate()` once the updated snapshot is readable and again after reconnecting across a gap. |
| A subscription delivering the initial query result and complete updates | Use `observe(selector, options, { next, error })` for reactive reads. Pass complete ordered snapshots to `next` and return the unsubscribe function. Supply `read` for one-shot access. |
| Only row deltas or transient messages | Use a snapshot endpoint if available. Otherwise the adapter must bootstrap and maintain the query's state, stable IDs and membership, and handle gaps or replay before it can emit complete results. |
| REST reads without any change feed | A `watch` can start a polling timer, call `invalidate()` on each tick and clear the timer in `stop()`. Choose the interval according to the provider's rate limits and acceptable staleness. |

Gitea's example publishes the three newest open issues from one public repository. An issue write through its REST API or UI sends a signed webhook. The receiver increments one repository revision in the shared Meteor Mongo database. Each process with subscribers observes that revision and re-reads current issues from Gitea. A delivery that never reaches the receiver can leave an active view stale until another delivery or fresh subscription. For stronger recovery, the adapter can add a periodic refresh or provider replay. [Try a write from another process](../../examples/gitea/README.md#run) · [Verify delivery across two Meteor instances](../../examples/gitea/README.md#verify)

## Cost and evolution

One active signal-based collection instance owns one change listener per Meteor process. A PostgreSQL table notification can still require a read for every distinct active query on that table, even when its result stays equal. Shared queries reduce repeated source work. DDP still maintains each subscriber's document ownership and sends its changes separately. Both source protocols process complete result windows. Mongo-specific count and returned-cursor optimizations continue to apply to eligible Mongo cursors.

A local probe connected 100 independent DDP clients to one Meteor process. The controlled source returned one document with a 5 ms asynchronous delay. These are counts per update and time to the last client's change over three updates.

| Queries across 100 subscribers | Source reads per update | Last client received the change |
| --- | ---: | ---: |
| Same query, default isolation | 100 | 595 to 603 ms |
| Same query and shared public scope | 1 | 14 to 16 ms |
| 100 distinct scoped queries, concurrency 8 | 100 | 76 to 79 ms |

Production capacity depends on query diversity, query cost, window size and DDP fan-out. Measure reads per signal, database pool wait time and subscriber delivery latency with real data. Routing invalidations by tenant or indexed key could reduce work for many disjoint queries. Durable logical decoding would also require consistent bootstrap, replay and window membership handling.

## Starting point and design decision

The v2 experiment started from `release/1.2.0` at `60bec1e` (PR 11 against `master`, package version `1.2.0-beta.3`). The PR adds nested publication autoruns, deferred readiness across async work, reuse and ownership of returned Mongo observers, query dependency options, and safe subscription metadata across identity changes. The optional server module uses that publication lifecycle. Applications supply their external drivers. The compatibility matrix in the repository runs Meteor 3.3.2 and 3.6. Its historical benchmark locks use `mongo@2.1.4` and `mongo@2.6.0` respectively. The runnable 3.6 example locks `mongo@2.6.1`, `ddp-server@3.6.1`, `minimongo@2.2.2`, and `pg@8.23.1`. [PR 11](https://github.com/nachocodoner/meteor-reactive-publish/pull/11) · [Publication options](../../PUBLICATION-OPTIONS.md) · [Example lock](../../examples/postgres/.meteor/versions)

| Approach | What it provides | Cost or limitation |
| --- | --- | --- |
| `ReactiveVarAsync` plus `pub.setData(key, value)` | An external callback can already wake an autorun and publish a scalar, aggregate or object through the subscription handle. `sub.data(key)` reads it. | An array under one key travels as a field. The application owns the external listener, refresh logic and any per-row collection view. Client `sub.setData` writes subscription metadata. |
| Manual `added/changed/removed` | Public DDP API, arbitrary sources, projections and incremental events | Each integration must manage initial delivery, ID membership, removals, overlapping owners, readiness and stop. |
| Collection-shaped facade with a snapshot cursor | Reuses the package's existing computation, returned-cursor dispatch, per-run membership and DDP session merge. Each source supplies a one-shot read and either a change signal or complete query snapshots. | Uses two internal cursor methods. A collection-wide signal can refresh every active query. A native query needs a listener and its latest result for each isolated computation or shared query. |
| Custom `Mongo.Collection` driver | Core internally delegates collection storage to a driver's `open` method. | The private driver surface, Mongo selectors, mutation methods, observers and Reactive Publish's Mongo prototype patches would all become compatibility obligations. A driver swap alone supplies no change feed. |

The native driver and the returned-cursor bridge are separate integration points. The facade implements `_getCollectionName()` and `_publishCursor(publication)`, the two methods used on this branch and by DDP to dispatch returned cursors. It uses the package's internal `observeUntracked` helper to detach shared work from the first subscriber's computation and publication context. Recheck these three internal contracts on a Meteor or Reactive Publish upgrade. [Meteor collection construction](https://github.com/meteor/meteor/blob/e730097ce42a0dbc4c134aeb1706147b02112844/packages/mongo/collection/collection.js) · [DDP cursor dispatch](https://github.com/meteor/meteor/blob/e730097ce42a0dbc4c134aeb1706147b02112844/packages/ddp-server/livedata_server.js) · [Returned result handling](../../lib/ReactivePublishServer.js) · [Context isolation](../../lib/PublicationContext.js)

## What Meteor supplies

| Responsibility | Existing Mongo publication | External publication |
| --- | --- | --- |
| Persistence | MongoDB server for a named server collection | PostgreSQL table, remote service or another authoritative source |
| Server access | `Mongo.Collection.find` creates a cursor. Reads include `fetchAsync`, `findOneAsync` and `countAsync`. Writes include `insertAsync`, `updateAsync` and `removeAsync`. | The facade delegates snapshots and supported writes to its source. SQL runs in the application's server pool. |
| Detecting changes | `observeChangesAsync` delivers initial additions and subsequent changes. Core chooses an eligible observe driver. Reactive Publish wraps cursor creation, reads and observers to attach dependencies and preserve their owner. | PostgreSQL signals a possible table change and the autorun re-reads its query. Firestore delivers the current query result directly. Both paths use AsyncTracker to rerun dependent code. |
| Publishing | The DDP subscription owns collection names, document IDs and fields. Reactive Publish reconciles IDs from the old and new run and delays readiness until initial work completes. | The external cursor submits its current documents with `publication.added`. The existing wrapper handles retained documents, cleared fields and retired memberships. DDP merges different subscriptions under its default `SERVER_MERGE` strategy. |
| Client representation | Minimongo holds the DDP documents and supports local reactive reads. An unnamed collection on either side is also local Minimongo. | The client uses exactly that named Minimongo view. The DDP collection name is independent of the SQL table name. |

On Meteor 3.3.2 the core Mongo driver chooses eligible oplog tailing when an oplog is configured, otherwise it polls. On 3.6 the default preference is Change Streams, oplog, then polling. Configuration, server topology, version and query shape affect eligibility. For example, the 3.6 Change Streams path checks for a replica set or sharded deployment and MongoDB 6.0.9+ or 7+. The repository also tests Redis Oplog as an alternative Mongo observation driver. PostgreSQL uses its own invalidation path. Meteor can still use Mongo for accounts, framework services and other app collections. [Meteor 3.3.2 driver selection](https://github.com/meteor/meteor/blob/46e5f2fcfda6a753357197921aba28a33fdad00b/packages/mongo/mongo_connection.js) · [Meteor 3.6 driver selection](https://github.com/meteor/meteor/blob/e730097ce42a0dbc4c134aeb1706147b02112844/packages/mongo/mongo_connection.js) · [Meteor collections and Minimongo](https://docs.meteor.com/api/collections.html) · [Meteor publication API](https://docs.meteor.com/api/meteor.html#Meteor-publish)

## Choosing a PostgreSQL change signal

| Mechanism | Outside writes and transaction behavior | Recovery and operating cost |
| --- | --- | --- |
| Statement trigger with `LISTEN/NOTIFY` | Ordinary SQL inserts, updates, deletes and truncates on the configured table signal at commit. A rollback sends nothing. Equal channel/payload notifications in one transaction can coalesce. Our empty payload carries no record, row image or operation. | The adapter installs the trigger on first reactive use by default. Keep a dedicated listening session outside transactions. Events during disconnect are lost. Commit a fresh `LISTEN` and read again. |
| Logical decoding / logical replication | WAL-backed transactions can identify changed rows independently of the writing application. Available old values and keys depend on replica identity and the plugin or publication. Row images still do not describe an arbitrary query's resulting window. | Configure logical WAL, slots, permissions and an appropriate consumer. Persist progress, handle replay, bootstrap a consistent snapshot and monitor WAL retention and slot health. Useful when re-querying an entire table's consumers becomes too expensive. |
| Explicit adapter invalidation | Easy to signal after an adapter-controlled write commits. Every other writer needs a way to deliver the same signal across server processes. | No database listener. Direct SQL and other uninstrumented writers can leave consumers stale indefinitely. |
| Periodic snapshot polling | Sees committed state regardless of writer and needs only read privileges. Intermediate states between polls can disappear. | Predictable staleness during healthy operation, repeated reads even at idle, and straightforward recovery on the next successful poll. Suitable for APIs without a usable change signal. |

PostgreSQL's ordinary `LISTEN` API subscribes to named channels. A trigger can identify the table or carry selected change details. Neither mechanism evaluates the membership, ordering or limit of each application's `SELECT`. For this experiment the trigger signals that the table may have changed, then PostgreSQL re-evaluates the complete query. This handles a row outside a top-three result moving into it. Notification payloads are visible to other database users, so the example publishes an empty payload. The configured trigger must cover every relation that can change the query. [LISTEN and initial synchronization](https://www.postgresql.org/docs/17/sql-listen.html) · [NOTIFY and transactions](https://www.postgresql.org/docs/17/sql-notify.html) · [Trigger privileges](https://www.postgresql.org/docs/17/sql-createtrigger.html)

Logical decoding can resume from a slot and may replay changes after a crash. A production consumer must handle duplicate delivery and the effect of lag on retained WAL. Replication publication row filters and column lists can reduce the stream for a table. A joined, aggregated, permission-filtered or limited result still needs application logic or another maintained relation. [Logical decoding and slots](https://www.postgresql.org/docs/17/logicaldecoding-explanation.html) · [Publication semantics](https://www.postgresql.org/docs/17/logical-replication-publication.html) · [Replication configuration](https://www.postgresql.org/docs/17/logical-replication-config.html) · [Replication privileges](https://www.postgresql.org/docs/17/logical-replication-security.html)

## Beta API review

The walkthrough uses only the public constructor, a cursor and a publication. Adapter authors choose the change protocol according to what the service can deliver. Two improvements emerged while checking the beta. Both are proposals.

| Current friction | Smallest change to consider | Compatibility |
| --- | --- | --- |
| A signal-based service can reject initial `watch` registration, but once `ready` resolves there is no dedicated way to report a permanent failure. For example, a provider can report that it revoked a webhook subscription while clients still see the last result. Today the adapter must recover or surface the failure through a later read and invalidation. | Give `watch` an optional terminal-error callback, with the same active-reader and cleanup semantics as `observe`'s `error`. | Existing one-argument watchers could continue working. A watcher that uses the new callback would explicitly opt into terminal failure. [Change protocols](#source-contract-and-guarantees) |
| The PostgreSQL adapter returns a string ID from insert and a row count from update or remove. The facade types all three results as `Promise<unknown>`, so TypeScript callers must narrow even a PostgreSQL update count before using it as a number. | Preserve source-specific write result types through the factory and collection, keeping `unknown` as the fallback for unspecified sources. | A declaration improvement can retain the current JavaScript methods, return values and read-only rejection behavior. [Public types](../../external.d.ts) · [PostgreSQL writes](../../lib/ExternalSources/postgres.js) |
