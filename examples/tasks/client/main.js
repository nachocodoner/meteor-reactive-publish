import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { Tracker } from 'meteor/tracker';

const Tasks = new Mongo.Collection('external_tasks', {
  defineMutationMethods: false,
});
Meteor.startup(() => {
  const status = document.getElementById('status');
  const sub = Meteor.subscribe('tasks.open', {
    onStop(error) {
      if (error) status.textContent = error.reason || 'Subscription stopped';
    },
  });
  Tracker.autorun(() => {
    if (!sub.ready()) return;
    status.textContent = 'Top three by priority';
    const rows = Tasks.find({}, { sort: { priority: -1, _id: 1 } }).fetch();
    document.getElementById('tasks').replaceChildren(
      ...rows.map((task) => {
        const li = document.createElement('li');
        li.dataset.id = task._id;
        li.textContent = task.title;
        return li;
      })
    );
  });
});
