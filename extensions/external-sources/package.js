Package.describe({
  name: 'nachocodoner:reactive-publish-remote-tests',
  summary: 'Remote Collection adapter contract tests',
});

Package.onUse(function (api) {
  api.versionsFrom('3.3.2');
});

Package.onTest(function (api) {
  api.use([
    'tinytest',
    'ecmascript',
    'random',
    'mongo',
    'nachocodoner:reactive-publish',
  ]);
  api.addFiles('external.tests.js', 'server');
  api.addFiles('mixed.tests.js', 'client');
});
