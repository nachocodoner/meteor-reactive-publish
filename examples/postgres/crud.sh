#!/bin/sh
# Run from the example directory with its Meteor development server running.
set -eu
meteor shell <<'JS'
(async () => {
  const { Tasks } = require('/server/main.js');
  const _id = 'example-' + require('node:crypto').randomUUID();
  await Tasks.insertAsync({ _id, title: 'Created from Meteor', priority: 100 });
  try {
    await Tasks.updateAsync(_id, { title: 'Updated from Meteor' });
    return await Tasks.find({ _id }).fetchAsync();
  } finally {
    await Tasks.removeAsync(_id);
  }
})()
JS
