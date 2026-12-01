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

1. The Meteor publication returns `Issues.find({ state: 'open' }, { limit: 3 })` inside `this.autorun`. The first active consumer attaches the change listener before its initial REST read. The GET is anonymous and scoped to the public demo repository. The source maps each issue to a stable string ID, issue number and title. [Publication and source](server/main.js)
2. Gitea sends an HTTP POST after an issue changes. The receiver verifies the HMAC-SHA256 signature on the original request bytes, checks the event and repository, then signals the source. It can acknowledge delivery as soon as the invalidation is scheduled. [Receiver](server/webhook.mjs) · [Gitea webhook headers and signatures](https://docs.gitea.com/usage/repository/webhooks/)
3. The dependent autorun re-reads the bounded REST result. Reactive Publish reconciles the documents over DDP and the browser renders its local Minimongo collection. A delayed or repeated event triggers a read of current state. The final subscriber releases the local listener. A later subscriber starts with a fresh GET. [Minimongo client](client/main.js) · [Gitea issue list implementation](https://github.com/go-gitea/gitea/blob/v28.4.0/routers/api/v1/repo/issue.go)

The example runs one Meteor server and has no polling timer. If a webhook is lost, the current subscription can stay stale until the next accepted event or a fresh subscription. For a service with lossy notifications, add a periodic refresh while consumers are active or resume a durable feed from a checkpoint. With multiple Meteor processes, distribute the verified signal to each process that owns active subscriptions. Keep the receiver's verification and the publication's read authorization separate when adapting this to private data.

## Verify

With both services running, install the repository's browser-test dependencies and run the checks from the repository root. Set `PUPPETEER_EXECUTABLE_PATH` if Puppeteer needs the path to your Chrome installation.

```sh
npm ci
npm --prefix examples/gitea test
```

The browser test writes to Gitea's REST API in another process. It verifies initial delivery, a live insert and rename, closing and reopening, and backfill after deleting an issue. It removes its test issues. A separate test checks signature validation and routing by event and repository.
