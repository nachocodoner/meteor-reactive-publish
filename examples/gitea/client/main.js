import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { Tracker } from 'meteor/tracker';

const Issues = new Mongo.Collection('gitea_issues', {
  defineMutationMethods: false,
});
Meteor.startup(() => {
  const status = document.getElementById('status');
  const sub = Meteor.subscribe('gitea.openIssues', {
    onStop(error) {
      if (error) status.textContent = 'Subscription stopped';
    },
  });
  Tracker.autorun(() => {
    if (!sub.ready()) return;
    const rows = Issues.find({}, { sort: { number: -1 } }).fetch();
    status.textContent = rows.length ? '' : 'No open issues';
    document.getElementById('issues').replaceChildren(
      ...rows.map((issue) => {
        const li = document.createElement('li');
        li.dataset.id = issue._id;
        li.textContent = '#' + issue.number + ' ' + issue.title;
        return li;
      })
    );
  });
});
