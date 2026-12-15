# Write a Remote Collection adapter

Already have a way to fetch data? Keep using it. An adapter is a plain object you pass to `new RemoteCollection(name, adapter)` on the server. To try it from scratch, [publish a task with Node's EventEmitter](../../README.md#write-a-task-adapter) and watch it disappear from the browser.

Start with `read`. Return the current documents, each with a stable string `_id`, or `[]` if there are none. Then choose the second function based on what your service sends:

- **“Something changed.”** Use [`subscribe(refresh)`](#write-a-read-only-adapter) and call `refresh()` when the change is readable. Reactive Publish will call `read` again.
- **“Here are the updated results.”** Use [`observe`](#use-a-query-subscription) to pass each complete result directly to the publication.

You can keep writing through your existing driver. The adapter only needs to hear about the changes.

## Write a read-only adapter

Suppose your API client, `api`, lists public issues and returns an unsubscribe function from `onChange`. You can pass that function straight through:

```javascript
import { Meteor } from 'meteor/meteor';
import { RemoteCollection } from 'meteor/nachocodoner:reactive-publish/remote';

const Issues = new RemoteCollection('issues', {
  async read({ state }) {
    const issues = await api.listIssues({ state });
    return issues.map(({ id, title }) => ({ _id: String(id), title }));
  },
  subscribe: refresh => api.onChange(refresh),
});

Meteor.publishReactive('issues.open', () => Issues.find({ state: 'open' }));
```

`Issues.find({ state: 'open' })` passes `{ state: 'open' }` to `read`. Your adapter decides which filters it supports. Here the API filters the issues and `map` picks the fields to publish. Clients subscribe to `issues.open` and read from a `Mongo.Collection` named `issues`.

Reactive Publish starts the listener before the first reactive read and calls the cleanup function when the last consumer stops. Here are three ways to adapt `subscribe` to your service:

- **Webhook:** Have your handler signal a change after verifying the delivery. The [Gitea example](../../examples/gitea/README.md#how-it-works) shares this signal across Meteor instances.
- **Async setup:** Return `{ ready, stop }` immediately. `ready` is a promise that resolves when the listener is active. `stop()` must work even during setup. [See how the Gitea listener handles cancellation](../../examples/gitea/server/issueChanges.js).
- **No change events:** Refresh periodically. For example, replace `subscribe` above with this method to check for changes once a minute:

```javascript
subscribe(refresh) {
  const timer = setInterval(refresh, 60_000);
  return () => clearInterval(timer);
}
```

## Add a filter to the task example

Start with the [task adapter and client](../../README.md#write-a-task-adapter) in the README. To support a minimum priority, replace just its `read` method. Keep the existing listener.

```javascript
read({ minPriority = 0 }) {
  return openTasks.filter(task => task.priority >= minPriority);
}
```

Replace the original `tasks.open` publication with this one.

```javascript
Meteor.publishReactive('tasks.open', () => Tasks.find({ minPriority: 2 }));
```

Try this in `meteor shell`. Only “Ship the release” appears in the browser.

```javascript
require('/server/main.js').setOpenTasks([
  { _id: 'first', title: 'Review the draft', priority: 1 },
  { _id: 'second', title: 'Ship the release', priority: 2 },
]);
```

For a badge, read the rows inside the autorun and publish a value with `setData`. The client subscribes to `tasks.count` and reads `await sub.data('count')`.

```javascript
Meteor.publishReactive('tasks.count', async function () {
  const rows = await Tasks.find({ minPriority: 2 }).fetchAsync();
  await this.setData('count', rows.length);
  this.ready();
});
```

## Use a query subscription

Firestore already sends the updated list through `onSnapshot`. Use the built-in [`firestoreAdapter`](../../examples/firestore/server/main.js) or follow this pattern for a similar SDK. This server example uses an initialized Firestore `db` and public tasks with a string `title`.

```javascript
import { RemoteCollection } from 'meteor/nachocodoner:reactive-publish/remote';

const query = db.collection('tasks').where('done', '==', false);
const rows = snapshot => snapshot.docs.map(doc => ({ _id: doc.id, title: doc.get('title') }));

const Tasks = new RemoteCollection('external_tasks', {
  read: async () => rows(await query.get()),
  observe(selector, options, { next, error }) {
    return query.onSnapshot(snapshot => next(rows(snapshot)), error);
  },
});
```

Returning `Tasks.find()` from a publication autorun uses the listener's first snapshot, including an empty one. The last consumer of that listener releases it. Outside an autorun, `fetchAsync()` uses the one-shot read.

Try the [Firestore emulator](../../examples/firestore/README.md) to use the built-in adapter, or [Gitea](../../examples/gitea/README.md) for a REST API with signed webhooks.

For method signatures, sharing, permissions and reconnect behavior, see the [technical reference](./REFERENCE.md).
