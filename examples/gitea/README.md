# Publish issues from a REST API and a webhook

Keep the Meteor app open beside Gitea. When you open, rename or close an issue in Gitea, the list of the three newest open issues updates in Meteor. Both services run locally.

## Run

Use Meteor 3.6, Node 22, Git and Gitea 28.4.0 with SQLite support. Put the `gitea` binary on your PATH. [Gitea downloads](https://github.com/go-gitea/gitea/releases/tag/v28.4.0)

Open two terminals in `examples/gitea`. Start Gitea in the first.

```sh
npm ci
npm run service
```

Once Gitea is listening on port 3309, create the demo repository and its signed webhook, then start Meteor in the second terminal.

```sh
npm run setup
npm start
```

Open [the Meteor app](http://127.0.0.1:3310). From another terminal, create an issue directly in Gitea.

```sh
curl --fail -u demo:local-demo-only \
  -H 'Content-Type: application/json' \
  -d '{"title":"Created outside Meteor"}' \
  http://127.0.0.1:3309/api/v1/repos/demo/tasks/issues
```

“Created outside Meteor” appears at the top. Sign in as `demo` with password `local-demo-only` and close it to see it disappear. [Local Gitea issues](http://127.0.0.1:3309/demo/tasks/issues)

## How it works

The webhook receiver checks the signature and repository. For an accepted issue event, its callback signals a change to that repository.

```js
issueWebhook(repository, Meteor.settings.giteaWebhookSecret, () =>
  notifyIssueChange(repository)
)
```

The `Issues` adapter listens for that signal. Each time it arrives, `read` fetches the latest open issues from Gitea's REST API.

```js
// In the Issues adapter
watch: (invalidate) => watchIssueChanges(repository, invalidate)
```

The publication returns the three newest issues. The browser sees each update through Minimongo.

```js
this.autorun(() =>
  Issues.find({ state: 'open' }, { limit: 3 }).share('public')
);
```

A missed delivery leaves active clients waiting for the next accepted event. [Complete server example](server/main.js)
