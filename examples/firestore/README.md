# Publish open tasks from the Firestore emulator

This example runs Firestore locally, without a cloud account, billing or credentials. A Meteor server subscribes to the three highest-priority open tasks. The browser reads the results from Minimongo. The PostgreSQL demo uses the same publication and client. [Shared publication](../tasks/server/publish.js) · [Shared client](../tasks/client/main.js) · [PostgreSQL example](../postgres/README.md)

## Run locally

Install the Meteor CLI with access to release 3.6, Node 22 and Java 21 or later. Open two terminals in `examples/firestore`. On the first run, the CLI downloads the emulator.

In the first terminal, start Firestore on `127.0.0.1:8080`.

```sh
npm ci
npm run emulator
```

Once the emulator is ready, seed two tasks and start Meteor in the second terminal.

```sh
npm run seed
npm start
```

Open [the local app](http://127.0.0.1:3000). “Inspect the publication” appears first, followed by “Edit a Firestore document”. The server and seed command use the same local `demo-reactive-publish` project. The browser connects only to Meteor. [Firebase demo projects and emulator connections](https://firebase.google.com/docs/emulator-suite/connect_firestore)

## Make a change outside Meteor

With the page open, run this command from a third terminal in `examples/firestore`. It writes directly to Firestore in an independent Node process.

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

“Updated outside Meteor” now appears first on the same page. Run `npm run seed` again to restore the original two documents. Stop Meteor and the emulator with Ctrl+C. The emulator discards its in-memory data on shutdown.

## How the publication works

The server constructs an `ExternalCollection` using `firestoreSource({ query, mapDocument })`. The query accepts equality on `done`, descending priority and a limit from 1 to 10. Document ID ascending breaks ties. The mapper exposes only the document ID, title, completion flag and priority. Private apps must add their authorization scope on the Meteor server. The server SDK has privileged access and the demo's Firestore rules deny direct browser access. [Source definition](server/main.js)

Both demos publish the same cursor from `this.autorun`.

```js
this.autorun(() =>
  Tasks.find({ done: false }, { sort: { priority: -1 }, limit }).share('public')
);
```

Firestore's native `onSnapshot()` delivers the initial result and subsequent query results. Subscribers to the same public window share one native listener per Meteor process. A change to that window reruns the dependent autoruns and updates Minimongo through DDP. PostgreSQL uses a table notification followed by a fresh query. Firestore's adapter is read-only and the example exposes no client write methods. Server-side PostgreSQL CRUD remains available. [Source contract and guarantees](../../extensions/external-sources/README.md)

## Verify

With Meteor and the seeded emulator running, execute the following from the repository root. The root dependencies provide Puppeteer. Set `PUPPETEER_EXECUTABLE_PATH` to a local Chrome executable if needed, or `APP_URL` if Meteor uses another port.

```sh
npm ci
npm --prefix examples/firestore test
```

- The SDK test counts one native listener, zero extra `get()` calls while observing, unsubscribe, and one `get()` for an explicit one-shot read.
- The reconnect test cuts the reader's TCP connection, commits a write through an independent connection, and checks that the original listener receives the updated result after reconnecting.
- The browser test writes from a separate process and checks the initial window, live inserts, priority changes, removal, backfill and overlapping DDP subscriptions.

All three tests remove their documents. These checks cover the emulator. Cloud indexes, IAM and production network behavior need separate verification. [Emulator differences](https://firebase.google.com/docs/emulator-suite/connect_firestore#how_the_cloud_firestore_emulator_differs_from_production)
