import { Mongo } from 'meteor/mongo';

// Every app instance observes the same marker for this repository. Issue data
// and access control stay in Gitea. No DDP mutation methods are registered.
const markers = new Mongo.Collection('gitea_webhook_revisions', {
  defineMutationMethods: false,
});

export function notifyIssueChange(repository) {
  return markers.upsertAsync(repository, { $inc: { revision: 1 } });
}

export function watchIssueChanges(repository, invalidate) {
  let handle,
    cancel,
    stopped = false;
  const cancelled = new Promise((resolve) => {
    cancel = resolve;
  });
  const signal = () => {
    // The initial REST read starts after registration and covers earlier marks.
    if (handle && !stopped) invalidate();
  };
  const registration = markers
    .find(repository)
    .observeChangesAsync({
      added: signal,
      changed: signal,
      removed: signal,
    })
    .then(async (observer) => {
      if (stopped) await observer.stop();
      else handle = observer;
    });
  return {
    ready: Promise.race([registration, cancelled]),
    stop() {
      stopped = true;
      cancel();
      return handle?.stop();
    },
  };
}
