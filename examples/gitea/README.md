# Publish issues from a REST API and a webhook

Open the Meteor app beside the local Gitea issue tracker. Create, rename, close or reopen an issue in Gitea and watch the three newest open issues update in Meteor. Gitea is a free, self-hosted service. Both processes run on loopback. You can try it without a cloud account, tunnel or external credentials. [Gitea project and license](https://github.com/go-gitea/gitea)

## Run

Use the Meteor CLI with release 3.6, Node 22, Git, a POSIX shell and the Gitea 28.4.0 binary on your PATH as `gitea`. Run `gitea --version` to check. The example uses Gitea's built-in SQLite support. [Gitea release binaries](https://github.com/go-gitea/gitea/releases/tag/v28.4.0)

In the first terminal, from the repository root, start Gitea.

```sh
cd examples/gitea
npm ci
npm run service
```

Once Gitea reports that it is listening on port 3309, start Meteor from a second terminal.

```sh
cd examples/gitea
npm run setup
npm start
```

Setup creates the local user `demo` with password `local-demo-only`, the public repository `demo/tasks`, an initial issue and a webhook subscribed to issue events. It generates a signing secret in the ignored `.local/settings.json` and configures it on both ends. You can rerun setup. The hook remains registered when the last Meteor subscriber leaves.

Open [the Meteor app](http://127.0.0.1:3310) and [the Gitea issues](http://127.0.0.1:3309/demo/tasks/issues). Sign into Gitea with the demo login and edit an issue. Alternatively, leave the Meteor page open and create an issue from another process.

```sh
curl --fail -u demo:local-demo-only \
  -H 'Content-Type: application/json' \
  -d '{"title":"Created outside Meteor"}' \
  http://127.0.0.1:3309/api/v1/repos/demo/tasks/issues
```

The title appears in the browser. Closing the issue in Gitea removes it and makes room for the next open issue. Stop both servers with Ctrl+C. Gitea keeps its local repository, SQLite database and configuration in `examples/gitea/.local`.

## How it works

1. The Meteor publication returns `Issues.find({ state: 'open' }, { limit: 3 }).share('public')` inside `this.autorun`. The first consumer observes a revision marker in Meteor's Mongo database before reading Gitea. The anonymous GET is scoped to the public demo repository and projects a stable string ID, issue number and title. [Publication and source](server/main.js)
2. Gitea sends an HTTP POST after an issue changes. The receiver verifies the signature on the original request bytes and checks the event and repository. It increments that repository's revision and acknowledges the webhook when the database write succeeds. All Meteor processes using that database can observe the revision. Issue documents stay in Gitea. [Receiver](server/webhook.mjs) · [Revision observer](server/issueChanges.js) · [Gitea webhook signatures](https://docs.gitea.com/usage/repository/webhooks/)
3. Each active Meteor instance refreshes the shared REST query. Reactive Publish sends changed documents over DDP and the browser renders its local Minimongo collection. A delayed or repeated event refreshes current state. The final subscriber releases the observer on its instance. A later subscriber starts with a fresh GET. [Minimongo client](client/main.js) · [Gitea issue list implementation](https://github.com/go-gitea/gitea/blob/v28.4.0/routers/api/v1/repo/issue.go)

If a webhook never reaches the receiver, a current subscription can stay stale until the next accepted delivery or a fresh subscription. For a provider with lossy notifications, add a periodic refresh or resume a durable feed from a checkpoint. Private repositories also require server-side read authorization and a visibility scope that reflects the authorized query.

## Verify

With both services running, install the repository's browser-test dependencies and run the checks from the repository root. Set `PUPPETEER_EXECUTABLE_PATH` if Puppeteer needs the path to your Chrome installation.

```sh
npm ci
npm --prefix examples/gitea test
```

The browser test writes to Gitea's REST API in another process. It verifies initial delivery, a live insert and rename, closing and reopening, and backfill after deleting an issue. It removes its test issues. A separate test checks signature validation and routing by event and repository.

To check delivery across two Meteor instances, leave the first app running on port 3310 and start a second from `examples/gitea` with the same Mongo database. The example's first app starts its development Mongo on port 3311.

```sh
MONGO_URL='mongodb://127.0.0.1:3311/meteor?directConnection=true' \
MONGO_OPLOG_URL='mongodb://127.0.0.1:3311/local?directConnection=true' \
METEOR_LOCAL_DIR="$PWD/.local/meteor-peer" \
node ../run.mjs app --port 127.0.0.1:3313 --settings .local/settings.json
```

In another terminal, run `APP_URL=http://127.0.0.1:3313 npm --prefix examples/gitea test` from the repository root. Gitea still delivers webhooks to port 3310. The assertions read Minimongo through the second app on port 3313.
