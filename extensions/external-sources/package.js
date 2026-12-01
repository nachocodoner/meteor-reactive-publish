Package.describe({
  name: 'nachocodoner:reactive-publish-external',
  version: '0.1.0',
  summary: 'Experimental reactive publications from external data sources',
});

Package.onUse(function (api) {
  api.versionsFrom('3.3.2');
  api.use(
    ['ecmascript', 'ejson', 'nachocodoner:reactive-publish@1.2.0-beta.3'],
    'server'
  );
  api.mainModule('server.js', 'server');
});

Package.onTest(function (api) {
  api.use([
    'tinytest',
    'ecmascript',
    'random',
    'mongo',
    'nachocodoner:reactive-publish',
  ]);
  api.use('nachocodoner:reactive-publish-external', 'server');
  api.addFiles('external.tests.js', 'server');
  api.addFiles('mixed.tests.js', 'client');
});
