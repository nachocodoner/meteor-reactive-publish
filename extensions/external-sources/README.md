# Adapting a Remote Collection

Use `read` with `watch` when your source tells you something changed. Use `read` with `observe` when it delivers the new query result itself.

## Write a read-only adapter

Start with the task adapter in the README. To support a minimum priority, replace just its `read` method. Keep the existing listener. [Task adapter and client](../../README.md#write-a-task-adapter)

```javascript
read({ minPriority = 0 }) {
  return openTasks.filter(task => task.priority >= minPriority);
}
```

Replace the original `tasks.open` publication with this one.

```javascript
Meteor.publishReactive('tasks.open', () => Tasks.find({ minPriority: 2 }));
```

Try this in `meteor shell`. Only “Ship the beta” appears in the browser.

```javascript
require('/server/main.js').setOpenTasks([
  { _id: 'first', title: 'Review the draft', priority: 1 },
  { _id: 'second', title: 'Ship the beta', priority: 2 },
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

For an SDK such as Firestore, pass each complete snapshot to `next` and return the SDK's unsubscribe function. This server example uses an initialized Firestore `db` and public tasks with a string `title`.

```javascript
import { ExternalCollection } from 'meteor/nachocodoner:reactive-publish/external';

const query = db.collection('tasks').where('done', '==', false);
const rows = snapshot => snapshot.docs.map(doc => ({ _id: doc.id, title: doc.get('title') }));

const Tasks = new ExternalCollection('external_tasks', {
  read: async () => rows(await query.get()),
  observe(selector, options, { next, error }) {
    return query.onSnapshot(snapshot => next(rows(snapshot)), error);
  },
});
```

Returning `Tasks.find()` from a publication autorun uses the listener's first snapshot, including an empty one. The last consumer of that listener releases it. Outside an autorun, `fetchAsync()` uses the one-shot read.

Try the [Firestore emulator](../../examples/firestore/README.md) to use the built-in adapter, or [Gitea](../../examples/gitea/README.md) for a REST API with signed webhooks.

For method signatures, sharing, permissions and reconnect behavior, see the [technical reference](./REFERENCE.md).
