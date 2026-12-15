# Changelog

All changes to `nachocodoner:reactive-publish` are documented here.

---

## [2.0.0-beta.1] Simpler Remote Collection adapters

- Write a [custom adapter](./README.md#write-a-task-adapter) with `read` and `subscribe(refresh)`. Return an unsubscribe function for immediate listeners or `{ ready, stop }` for asynchronous setup. Use `observe` when a service delivers complete query results.
- **Breaking change from beta.0:** replace `/external` with `/remote` and `watch` with `subscribe`. Import `RemoteCollection`, `postgresAdapter` and `firestoreAdapter` in place of `ExternalCollection`, `postgresSource` and `firestoreSource`. The TypeScript types are now `RemoteAdapter<T>` and `RemoteCursor<T>`. [Adapter guide](./extensions/external-sources/README.md)

---

## [2.0.0-beta.0]

- Add Remote Collections for publishing live queries from PostgreSQL, Firestore and services with webhooks. The server returns an `ExternalCollection` cursor from a publication autorun, and clients query the published documents in Minimongo. [Publish open tasks from PostgreSQL](./README.md#publish-open-tasks-from-postgresql)
- Add `cursor.share(scope)` for identical authorized queries on one collection instance. Concurrent subscribers can reuse one read or native listener. Signal-based shared queries coalesce refreshes and limit concurrent reads. The default keeps each subscriber's query isolated.
- Discard failures from retired external cursors so a late rejection cannot stop a replacement publication. Active failures still reach the subscriber.
- Generate indexable predicates for PostgreSQL equality and use `IS NULL` for null values. The Gitea example propagates accepted webhook changes to subscribers across Meteor instances. [Adapter examples](./extensions/external-sources/README.md)

---

## [1.2.0] Reactive Publication Performance

### What's new

- Reuse observers for unchanged queries, release unused observers and cleanup callbacks, and wait for initial asynchronous publication work before marking a subscription ready. Documents stay on the client while any publication autorun still owns them.
- Nest publication autoruns so a child can react to its own inputs without repeating a parent lookup. Children keep their own dependencies across `await` and stop with their parent.
- Tune individual autoruns with `countDependencies: 'membership'`, `cursorDependencies: 'onRead'`, and `returnedCursorStrategy: 'incremental'`. [Options and examples](./docs/PUBLICATION-OPTIONS.md)
- Generate native TypeScript declarations with `meteor types` on Meteor 3.6 and later. Apps using `zodern:types` can keep their existing setup.

### Fixes and upgrading

- Preserve documents emitted by custom cursor hooks when an observer is reused. Keep returned cursors live with both native Mongo and Redis Oplog while tracking only publication reads with `onRead`.
- Keep subscription metadata scoped to the current publication across login and logout, and allow initialization to retry after an error.
- Client `sub.setData()` waits for the server to accept the write. Await or handle the returned promise: it can reject if the subscription stops or the connection is interrupted. Interrupted writes are not replayed automatically. [Subscription data behavior](./README.md#reactive-derived-data-publish)

In the recorded beta benchmark, upgrading from 1.1.1 took **29.7% less Meteor process CPU per write** and lowered **p95 client update latency by 27.3%** with identical DDP traffic. The benchmark used a sorted feed on Meteor 3.6; gains depend on the workload. [Measurements](./bench/PUBLICATION-MEASUREMENTS.md#what-an-upgrade-gives-you-by-default)

---

## [1.2.0-beta.3]

- Serialize subscription metadata initialization, writes and cleanup when login or logout recreates a publication under the same subscription ID. Concurrent `setData` calls could previously fail with a duplicate metadata ID, including on stable 1.1.1.
- Keep retired publication callbacks from reading or changing replacement metadata, and prevent old cleanup from removing the replacement's data. Metadata remains lazy and belongs to the publication; stopping a child autorun retains its metadata keys.
- Retry metadata initialization on a later access after an insertion fails, without hiding the original failure or claiming ownership of a missing row.
- Acknowledge client `setData` writes only after the server accepts them, including for active publications registered before the wrapper. Reject unavailable subscriptions with `subscription-data-unavailable`; interrupted writes are not automatically replayed into a replacement session.

---

## [1.2.0-beta.2]

- Fix a cold returned cursor hanging before `ready` with `cursorDependencies: 'onRead'` and Redis Oplog. The driver's initial fetch no longer counts as a read by the publication, including when the app initializes the driver itself. Edits still reach the subscriber without rerunning a returned-only cursor.
- Preserve ownership of a directly published parent cursor when a nested computation reads the same query: the driver's internal callbacks no longer inherit another computation's publication context.
- Let a publication react to a cursor change without making the observe driver's delivery queue wait for that rerun. A publication can now observe a previously removed row again even if the driver serializes delivery and observer registration on the same queue.

---

## [1.2.0-beta.1]

- Fix a regression in beta.0's returned-cursor observer reuse. A custom `_publishCursor` that sent a row to two collection names could lose its second copy immediately after readiness, even in a single autorun with default options. Reused observers now retain the collection names and document IDs actually published; replacing a cursor still releases its obsolete rows.

---

## [1.2.0-beta.0] Reactive Publication Performance

Existing publications reuse observers and release unused resources sooner with the default settings. The beta also adds nested publication autoruns, three options for tuning individual autoruns, and native TypeScript declarations.

### Publication lifecycle

Subscriptions become ready after their initial asynchronous autoruns finish. Each subscriber keeps its own set of documents as cursors change. When multiple autoruns publish a document to the same subscriber, it stays on the client until the last autorun stops publishing it.

Unchanged queries reuse their cursor observers. Replaced cursors release their observers and cleanup callbacks, and autoruns discard stale dependencies on rerun. Application callbacks registered with `this.onStop` still run when the subscription stops. Callbacks registered inside a private `_publishCursor` hook run when that cursor retires. The package creates subscription metadata on demand when a publication uses the data API.

### Nested publication autoruns

A nested autorun can rerun when its own inputs change without repeating its parent's lookup. Each tracks its dependencies across `await`. When the parent reruns, it stops the previous child. If this happens during startup, readiness waits for the replacement child. [Nested publication example](./README.md#nest-an-autorun-inside-a-lookup)

### Per-autorun options

Pass options to `this.autorun(fn, options)` or `Meteor.publishReactive(name, fn, options)`. Each autorun can choose its own settings.

- Use `countDependencies: 'membership'` for counters such as the number of open tickets. It enables read tracking and skips recounts for eligible queries when field edits leave the matching IDs unchanged. The default `'documents'` tracks document changes.
- Use `cursorDependencies: 'onRead'` for a join that reads parent documents and returns a live child cursor. Child edits reach the client through the cursor. The default `'onFind'` also tracks cursor creation.
- Use `returnedCursorStrategy: 'incremental'` for a long-lived publication over a changing list of IDs. Eligible queries reuse observers for IDs that remain selected. The default is `'standard'`. [Examples and measured tradeoffs](./docs/PUBLICATION-OPTIONS.md)

### TypeScript

Meteor 3.6 apps can load this package's declarations with `meteor types`. This includes autocomplete for all three autorun options and types for the data a client reads from its subscription. Earlier Meteor 3 apps can continue using `zodern:types`. [TypeScript setup](./README.md#typescript-support)

### Performance with default settings

In five paired runs on Meteor 3.6, four subscribers watched the two highest-scoring posts as scores changed. Compared with 1.1.1, a beta build used **29.7% less Meteor process CPU per write** and reduced **p95 update latency by 27.3%**, with identical DDP traffic. After 120 measured writes, the subscriptions retained 17 cleanup callbacks, down from 977. [Workload, results and reproduction steps](./bench/PUBLICATION-MEASUREMENTS.md#what-an-upgrade-gives-you-by-default)

---

## [1.1.1]

### Fixes

- Fixed reactivity preservation with skipped 'added' callbacks in ReactiveMongoServer ([#8](https://github.com/nachocodoner/meteor-reactive-publish/pull/8))

---

## [1.1.0] Reactive Derived Data Publish

This release introduces **derived data publishing** ([peerlibrary:subscription-data](https://github.com/peerlibrary/meteor-subscription-data)), a way to push arbitrary reactive values to clients alongside (or instead of) cursor data, without restarting subscriptions.

### What's New

**`pub.setData(key, value)` / `pub.data(key)`**

Publish any value: counts, stats, aggregation results, external state, directly to the client as reactive subscription data. Clients read it with `sub.data(key)`, which is reactive via `Tracker`.

**Client-to-server data flow**

Clients can also push data back to the server via `sub.setData(key, value)`. The publication reacts to it (e.g. a `limit` for pagination), enabling patterns like infinite scroll without restarting the subscription.

**Works inside `autorun`**

Call `pub.setData()` inside `this.autorun()` to make derived values reactive, they recalculate whenever their dependencies change.

### Highlights

- **Infinite scroll with reactive count**: publish a paginated window and a live total count; clients adjust the limit on the fly.
- **External reactive sources**: push data from APIs, intervals, or third-party services to clients using `setData`.
- **Derived stats via aggregation**: run Mongo aggregation pipelines reactively and stream results as subscription data.

See [examples in README →](./README.md#reactive-derived-data-publish)

---

## [1.0.0] Reactive Composed Data Publish

Initial release. Brings reactive publishing with async support to **Meteor 3**, reviving and modernizing the work from [peerlibrary:reactive-publish](https://github.com/peerlibrary/meteor-reactive-publish) for the fiber-free environment.

### What's New

**`this.autorun(fn)` in publications**

Run an autorun block inside a publication. When reactive dependencies change, the block reruns and the published cursors update, without restarting the subscription. Supports `async` functions.

**`Meteor.publishReactive(name, fn)`**

Shorthand for publications with a single autorun. Cleaner syntax for the most common reactive publish pattern.

**`AsyncTracker` and `ReactiveVarAsync`**

Async-safe reactivity primitives for the server. `ReactiveVarAsync` lets you drive autoruns from external async sources (e.g. timed intervals, API polling).

**Unique cursors per computation**

Cursors are deduplicated per autorun computation to avoid redundant re-instantiation on rerun.

### Highlights

- **Reactive composed data**: publish related collections that update when foreign keys change (e.g. user's subscribed posts).
- **Time-based queries**: use `ReactiveVarAsync` with `setInterval` to republish data on a schedule.
- **Multiple autoruns**: define independent autorun blocks in one publication for fine-grained reactive triggers per collection.

See [examples in README →](./README.md#reactive-composed-data-publish)
