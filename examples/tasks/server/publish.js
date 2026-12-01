import { Meteor } from 'meteor/meteor';

export function publishOpenTasks(Tasks) {
  // This example publishes public tasks. Private applications add trusted scope
  // (such as this.userId) to the selector and allowlist public fields in the source.
  Meteor.publish('tasks.open', function (limit = 3) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10)
      throw new Meteor.Error('invalid-limit');
    this.autorun(() =>
      Tasks.find({ done: false }, { sort: { priority: -1 }, limit }).share(
        'public'
      )
    );
  });
}
