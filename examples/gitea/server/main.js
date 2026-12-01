import { Meteor } from 'meteor/meteor';
import { WebApp } from 'meteor/webapp';
import { ExternalCollection } from 'meteor/nachocodoner:reactive-publish/external';
import { issueWebhook } from './webhook.mjs';
import { notifyIssueChange, watchIssueChanges } from './issueChanges';

const repository = 'demo/tasks';
WebApp.handlers.post(
  '/hooks/gitea',
  WebApp.express.raw({
    type: 'application/json',
    limit: '1mb',
    inflate: false,
  }),
  issueWebhook(repository, Meteor.settings.giteaWebhookSecret, () =>
    notifyIssueChange(repository)
  )
);

const Issues = new ExternalCollection('gitea_issues', {
  async read({ state }, { limit }) {
    const url = new URL(
      'http://127.0.0.1:3309/api/v1/repos/' + repository + '/issues'
    );
    url.search = new URLSearchParams({ state, type: 'issues', limit, page: 1 });
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok)
      throw new Error('Gitea issue list returned ' + response.status);
    const issues = await response.json();
    return issues.map(({ number, title }) => ({
      _id: String(number),
      number,
      title,
    }));
  },
  watch: (invalidate) => watchIssueChanges(repository, invalidate),
});

Meteor.publish('gitea.openIssues', function () {
  this.autorun(() =>
    Issues.find({ state: 'open' }, { limit: 3 }).share('public')
  );
});
