# Publish open tasks from the Firestore emulator

Use Firestore's native query listener to publish the three highest-priority open tasks. The emulator runs locally without a cloud account.

## Run locally

Use Meteor 3.6, Node 22 and Java 21 or later. Open two terminals in `examples/firestore`. Start the emulator in the first.

```sh
npm ci
npm run emulator
```

Once the emulator is listening on port 8080, add two tasks and start Meteor in the second terminal.

```sh
npm run seed
npm start
```

Open [the Meteor app](http://127.0.0.1:3000). “Inspect the publication” comes first.

## Make a change outside Meteor

In a third terminal in `examples/firestore`, give the second task a higher priority.

```sh
node --input-type=module <<'JS'
import { db } from './server/database.mjs';
try {
  await db.collection('tasks').doc('second').update({
    priority: 25,
    title: 'Updated outside Meteor',
  });
} finally {
  await db.terminate();
}
JS
```

“Updated outside Meteor” moves to the top. Firestore's `onSnapshot()` delivers the updated query result to the adapter. The publication updates Minimongo, and the same client code used in the PostgreSQL demo renders the list. Run `npm run seed` to restore the tasks. [Source definition](server/main.js) · [Shared client](../tasks/client/main.js)
