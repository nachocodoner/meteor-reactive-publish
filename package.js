Package.describe({
  name: 'nachocodoner:reactive-publish',
  version: '2.0.0-beta.0',
  summary: 'Reactive publish for Meteor with async support',
  git: 'https://github.com/nachocodoner/meteor-reactive-publish',
  documentation: 'README.md',
});

Package.onUse(function (api) {
  api.versionsFrom(['3.0.1']);
  api.use([
    'ecmascript',
    'ejson',
    'diff-sequence',
    'mongo',
    'minimongo',
    'tracker',
    'reactive-var',
  ]);

  if (typeof api.types === 'function') {
    api.types('index.native.d.ts');
    // Apps using zodern can read these files from the same published isopack.
    api.addAssets(
      [
        'index.d.ts',
        'reactive-publish.d.ts',
        'external.d.ts',
        'package-types.json',
      ],
      'server'
    );
  } else {
    api.use('zodern:types@1.0.13');
  }

  // Export the AsyncTracker and ReactiveVarAsync
  api.export('AsyncTracker');
  api.export('ReactiveVarAsync');

  // Add the files for client and server
  api.addFiles(
    [
      'lib/ReactiveAsync/AsyncTracker.js',
      'lib/ReactiveAsync/ReactiveVarAsync.js',
      'lib/ReactiveAsync/ComputedField.js',
      'lib/ReactiveAsync/DataLookup.js',
      'lib/ReactiveData/ReactiveData.js',
    ],
    ['client', 'server']
  );

  // Add the files for client only
  api.addFiles(['lib/ReactiveAsync/ClientAsyncContext.js'], 'client');

  // Add the files for server
  api.addFiles(
    [
      'lib/ReactiveMongo/ReactiveMongoServer.js',
      'lib/ReactivePublishServer.js',
    ],
    'server'
  );

  // Add the main module for the server
  api.mainModule('main.js', ['client', 'server']);
  api.addFiles(
    [
      'external.js',
      'lib/ExternalSources/ExternalCollection.js',
      'lib/ExternalSources/SharedReads.js',
      'lib/ExternalSources/firestore.js',
      'lib/ExternalSources/postgres.js',
    ],
    'server',
    { lazy: true }
  );
});

Package.onTest(function (api) {
  api.use([
    'ecmascript',
    'reactive-var',
    'insecure',
    'random',
    'check',
    'jquery',
    'ddp-client',
    'mongo',
  ]);
  api.use(['accounts-base', 'accounts-password']);
  api.use(['tinytest', 'test-helpers']);
  api.use('nachocodoner:reactive-publish');

  // Add the test files for server
  api.addFiles(['lib/ReactiveMongo/ReactiveMongoServer.tests.js'], ['server']);
  api.addFiles(['lib/ReactivePublishServer.tests.js'], ['server']);

  // Add the test files for server and client
  api.addFiles([
    'lib/testHelpers.js',
    'lib/ReactiveAsync/AsyncTracker.tests.js',
    'lib/ReactiveAsync/ReactiveVarAsync.tests.js',
    'lib/ReactiveAsync/ComputedField.tests.js',
    'lib/ReactiveAsync/DataLookup.tests.js',
    'lib/ReactiveAsync/ReactiveAsyncShowcase.tests.js',
    'lib/ReactivePublish.tests.js',
    'lib/ReactivePublishLifecycle.tests.js',
    'lib/CursorDependencyModes.tests.js',
    'lib/ReturnedCursorStrategy.tests.js',
    'lib/ReactivePublishVsNonReactive.tests.js',
    'lib/ReactiveData/ReactiveData.tests.js',
    'lib/ReactiveData/ReactiveDataShowcase.tests.js',
  ]);
});
