# Reactive publications from external sources

Reactive Publish v2 adds a server module for reading and returning external documents inside a publication autorun. PostgreSQL and Firestore publish the same task view. The Gitea example publishes open issues using Node's built-in `fetch` and signed webhooks. Install only the driver your server uses. To use the unreleased beta in an app, link this checkout as `packages/reactive-publish` and add `nachocodoner:reactive-publish`. Each example runner selects the local package automatically. The experimental companion package re-exports the same server API for existing checkouts. [PostgreSQL](../../examples/postgres/README.md) · [Firestore](../../examples/firestore/README.md) · [REST and webhooks with Gitea](../../examples/gitea/README.md)

```js
import pg from 'pg';
import { Meteor } from 'meteor/meteor';
import { ExternalCollection, postgresSource } from 'meteor/nachocodoner:reactive-publish/external';

const config = { connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, keepAlive: true };
const pool = new pg.Pool(config);
pool.on('error', (error) => console.error(error.message));
const Tasks = new ExternalCollection('public_tasks', postgresSource({
  pool, createClient: () => new pg.Client(config),
  table: 'tasks', columns: ['title', 'done', 'priority'],
}));

Meteor.publish('tasks.open', function () {
  this.autorun(() => Tasks.find({ done: false }, { sort: { priority: -1 }, limit: 3 }).share('public'));
});
```

On the client, declare `new Mongo.Collection('public_tasks', { defineMutationMethods: false })`, subscribe to `tasks.open`, and query that local collection. Supply a client-side sort when displaying an ordered result. For derived subscription metadata, a server autorun can instead read `await Tasks.find(filter).fetchAsync()` and pass a summary to `await this.setData('summary', value)`.

## PostgreSQL notification setup

Omit the `channel` option for automatic setup. The first reactive consumer derives a stable channel from the schema and table, installs a trigger function and an AFTER statement trigger in one transaction, then issues `LISTEN` before reading the initial snapshot. PostgreSQL fires the trigger on every qualifying statement and sends notifications at commit. A one-shot read outside an autorun only reads the table.

The first installation needs a listener login with `CREATE` on the schema and `TRIGGER` on the table, in addition to normal schema access. Multiple Meteor processes starting together reuse one installation. The database objects persist when the app stops. Subsequent consumers verify and reuse them, including with a read-only login. The installer reports a conflict if an existing object under its generated name is incompatible or the trigger has been disabled. [PostgreSQL trigger privileges](https://www.postgresql.org/docs/17/sql-createtrigger.html)

If migrations already install a trigger, pass its channel name, for example `channel: 'tasks_changed'`. The adapter then issues `LISTEN` directly and leaves setup to the migration. Keep this option for a deployment using the original demo trigger if you want to reuse it.

## Starting point and design decision

The baseline is `release/1.2.0` at `60bec1e`, the head of PR 11 against `master`, with package version `1.2.0-beta.3`. The PR adds nested publication autoruns, deferred readiness across async work, reuse and ownership of returned Mongo observers, query dependency options, and safe subscription metadata across identity changes. The extension leaves the existing runtime and its npm dependency graph intact. The compatibility matrix in the repository runs Meteor 3.3.2 and 3.6. Its historical benchmark locks use `mongo@2.1.4` and `mongo@2.6.0` respectively. The runnable 3.6 example locks `mongo@2.6.1`, `ddp-server@3.6.1`, `minimongo@2.2.2`, and `pg@8.23.1`. [PR 11](https://github.com/nachocodoner/meteor-reactive-publish/pull/11) · [Publication options](../../PUBLICATION-OPTIONS.md) · [Example lock](../../examples/postgres/.meteor/versions)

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

## Source contract and guarantees

- `read(selector, options)` returns a complete array of plain EJSON documents or a promise for it. Each row has a distinct, stable, nonempty string `_id`. Choose a separate DDP collection name for each identity namespace. Object prototype property names are reserved. Top-level field names cannot contain dots or begin with `$`. Omit a field to clear it in a later snapshot. Use `null` to publish an explicit null value.
- `watch(invalidate)` synchronously returns `{ ready: Promise, stop() }`. Resolve `ready` after the listener is active. Reject it if initial registration fails. `stop()` detaches resources, including a pending registration, and settles any outstanding readiness wait. Call `invalidate()` after the underlying data is visible to a new read and after reconnecting across a gap. It schedules work and returns immediately. The callback never waits for a publication to finish.
- Sources that can subscribe to query results may implement `observe(selector, options, { next, error })` in place of `watch`. Return an unsubscribe function synchronously. Deliver the complete ordered result to `next(rows)` once the subscription is established (use `[]` for an empty result), then again whenever it changes. Initial delivery and subsequent updates come from the same listener. After a temporary gap the provider must deliver the current result. Report a terminal failure through `error(cause)`. The facade cancels the listener and surfaces the failure on the reactive read. If both protocols are supplied, reactive reads use `observe`.
- `insert(document)`, `update(id, fields)` and `remove(id)` are optional. Calling a missing write method rejects with the operation name. Keep the native client or pool in application code for transactions and source-specific queries.
- `find` constructs a query. An unconsumed cursor opens no listener. `fetchAsync()` outside a computation calls `read` once. Inside an autorun it registers the dependency before awaiting readiness. A `watch` consumer then calls `read`. An `observe` consumer uses the latest delivered snapshot, including on the first run. Returning the cursor from `this.autorun` or `Meteor.publishReactive` follows the same path and publishes the rows.
- Within one computation, a native query listener survives a rerun with the same collection, selector and options, including sort-key order. A changed snapshot invalidates that computation. An EJSON-equal snapshot leaves it alone. Each read gets its own copy. Independent computations keep separate native listeners by default.
- A signal during an in-flight read schedules another pass. Bursts can coalesce. After changes settle and reads succeed, the client converges to current state and may skip intermediate transactions. A stopped computation discards both late results and late errors. An active read error still reaches the publication. An already running driver query can finish in the pool.
- On a rerun, AsyncTracker replaces the prior dependency edges. A new selector reads its own snapshot. When the run finishes it releases obsolete sources and native query listeners. Stopping a computation immediately detaches its native listeners, even while waiting for an initial result, and ignores late callbacks. Nested computations inherit Reactive Publish's existing parent-stop behavior. The final PostgreSQL consumer releases the shared listener, its connection and its reconnect timer.
- An established PostgreSQL listener retries after driver `error` or `end`, with delays from 100 ms to 5 s. Successful re-registration signals a full refresh. Detection time for a silent network failure depends on TCP keepalive and the host. The last delivered view may remain visible during an outage. Initial registration failures and snapshot query errors propagate to the publication. After such an error, the application can start a fresh subscription. [node-postgres client events](https://node-postgres.com/apis/client)

## Sharing an authorized query

Use `find(selector, options).share(scope)` when the selected rows and their public fields are safe for every subscriber in that scope. Authorize the subscription first and include all row restrictions in the query. A scope is a trusted, nonempty string supplied by the server. It identifies readers allowed to reuse a result and grants no permissions itself. Use `'public'` for public data. For tenant data, verify membership reactively, include the tenant in the selector, and include every visibility distinction in the query or scope. Leave user-dependent sources isolated if their inputs cannot express that distinction. Shared reads run detached from the first subscriber's publication context.

One collection instance in one process shares only exact EJSON scopes, selectors and options, including sort-key order. A shared `watch` query reads once for initial subscribers and refreshes once per coalesced signal. A shared `observe` query opens one native listener. Each consumer gets a copy of the snapshot and owns its own DDP publication. A changed result schedules each dependent autorun independently. An equal result skips those reruns. Switching queries or stopping the last consumer drops the cached rows and detaches the listener. A `fetchAsync()` outside a computation always makes a fresh one-shot read.

The optional third constructor argument, e.g. `new ExternalCollection(name, source, { maxConcurrentReads: 4 })`, limits concurrent shared signal-based reads on that instance. The default is eight, including initial reads. Each query has at most one running read and one pending refresh. Choose the limit against the database pool or API quota. An in-flight read occupies a slot until the driver settles, even if its last subscriber leaves. Set a source-side statement or request timeout when reads can hang. Native SDK subscriptions and isolated reads retain their own scheduling.

## PostgreSQL operation inventory

| Operation | Supported behavior |
| --- | --- |
| `find(selector, options)`, `cursor.fetchAsync()` | One schema-qualified table. Equality on allowed columns and `_id`, joined with AND. SQL null matches null. Sort directions are `1` or `-1`. A nonnegative integer limit includes zero. Primary key ascending breaks ties and supplies the default order. |
| Returning a cursor or cursor array | Returned external and Mongo cursors can coexist under different DDP names. The existing duplicate collection-name rule applies within a publication. Separate subscriptions may overlap under the default Meteor merge strategy. Set a local Minimongo sort to display a window in order. PostgreSQL collation and null ordering can differ from the client's sort. |
| `insertAsync(doc)` | Requires an explicit string `_id`. Returns that ID. The SQL schema owns defaults, constraints and nullability. |
| `updateAsync(id, fields)`, `removeAsync(id)` | Single primary key. Update patches the listed fields, preserves the others and rejects an empty patch or a primary-key change. Both return the affected-row count, including zero. |
| Projections and types | The configured columns are the publishable field allowlist. Text primary key `id` maps to `_id` without numeric coercion. Supported field values are strings, booleans, safe integers and SQL null. Supply a custom source for composite keys, date/decimal conversion, joins or a different public schema. |
| Other Meteor operations | This facade has no sync reads/writes, `findOneAsync`, `countAsync`, raw Mongo collection, Mongo modifiers/operators, offsets, upsert, multi-update, per-query projection, ordered observe callbacks, or client mutations. Unsupported query keys/options and omitted write capabilities raise errors. Use the application's own `pg` client for native SQL. |

The PostgreSQL adapter parameterizes all values, including limits, and accepts simple quoted identifiers from server configuration. The application chooses authorized predicates in its publication using trusted information such as `this.userId`. Reject unauthorized access before returning a cursor. Keep credentials, the pool and CRUD on the server. If exposing a Meteor method, authenticate it and authorize that row and operation independently. The example has public read access and includes zero DDP write methods. [Parameterized queries and identifiers](https://node-postgres.com/features/queries)

## Extending to an API or webhook

A verified webhook, SDK callback, SSE message or WebSocket message can wake the same autorun. Choose the source contract based on what the provider delivers. The runnable Gitea example uses an issue webhook and a bounded REST read. [Try the local example](../../examples/gitea/README.md)

| What the service provides | How to connect it |
| --- | --- |
| A readable snapshot and a change signal | Implement `read` and `watch(invalidate)`. Call `invalidate()` once the updated snapshot is readable and again after reconnecting across a gap. |
| A subscription delivering the initial query result and complete updates | Use `observe(selector, options, { next, error })` for reactive reads. Pass complete ordered snapshots to `next` and return the unsubscribe function. Supply `read` for one-shot access. |
| Only row deltas or transient messages | Use a snapshot endpoint if available. Otherwise the adapter must bootstrap and maintain the query's state, stable IDs and membership, and handle gaps or replay before it can emit complete results. |
| REST reads without any change feed | A `watch` can start a polling timer, call `invalidate()` on each tick and clear the timer in `stop()`. Choose the interval according to the provider's rate limits and acceptable staleness. |

For a single-process service, a verified receiver can emit a local event.

```js
const Issues = new ExternalCollection('public_issues', {
  async read({ project }) {
    const issues = await service.listIssues(project);
    return issues.map(({ id, title }) => ({ _id: String(id), title }));
  },
  watch(invalidate) {
    events.on('issuesChanged', invalidate);
    return {
      ready: Promise.resolve(),
      stop() { events.off('issuesChanged', invalidate); },
    };
  },
});
```

The runnable Gitea example distributes the signal by incrementing one repository revision in the shared Meteor Mongo database. Each process with subscribers observes that revision and reads current issues from Gitea. A provider that can silently drop webhooks needs periodic invalidation or replay for recovery. An asynchronous external subscription should attach before its initial read and signal again after resubscribing. [Cross-process example](../../examples/gitea/README.md)

## Firestore query subscriptions

`firestoreSource({ query, mapDocument })` accepts a server-side function that builds a native Firestore query from the allowed selector and options. The application chooses supported filters, order and limit, and maps each Firestore document to public EJSON fields with a stable `_id`. Map SDK-specific values such as timestamps or document references explicitly when exposing them. This adapter implements reactive and one-shot reads. The example uses the native SDK in a separate process for writes. [Example query and projection](../../examples/firestore/server/main.js)

The Node SDK's `Query.onSnapshot` supplies both the initial result and later results, including changes in membership of a limited window. The adapter forwards `snapshot.docs` in query order. Each changed result can rerun its autorun without an additional `Query.get()`. An ordinary one-shot `fetchAsync()` calls `get()` once. The SDK manages the transport. In the emulator test, the original listener receives an update committed while its TCP connection was down. If the SDK reports a terminal listener error, a fresh subscription is required. [Reconnect test](../../examples/firestore/tests/reconnect.test.mjs) · [Firestore query API](https://docs.cloud.google.com/nodejs/docs/reference/firestore/latest/firestore/query) · [Listener lifecycle and errors](https://firebase.google.com/docs/firestore/query-data/listen)

## Cost and evolution

One active signal-based collection instance owns one change listener per Meteor process. A PostgreSQL table notification can still require a read for every distinct active query on that table, even when its result stays equal. Shared queries reduce repeated source work. DDP still maintains each subscriber's document ownership and sends its changes separately. Both source protocols process complete result windows. Mongo-specific count and returned-cursor optimizations continue to apply to eligible Mongo cursors.

A local probe connected 100 independent DDP clients to one Meteor process. The controlled source returned one document with a 5 ms asynchronous delay. These are counts per update and time to the last client's change over three updates.

| Queries across 100 subscribers | Source reads per update | Last client received the change |
| --- | ---: | ---: |
| Same query, default isolation | 100 | 595 to 603 ms |
| Same query and shared public scope | 1 | 14 to 16 ms |
| 100 distinct scoped queries, concurrency 8 | 100 | 76 to 79 ms |

Production capacity depends on query diversity, query cost, window size and DDP fan-out. Measure reads per signal, database pool wait time and subscriber delivery latency with real data. Routing invalidations by tenant or indexed key could reduce work for many disjoint queries. Durable logical decoding would also require consistent bootstrap, replay and window membership handling.
