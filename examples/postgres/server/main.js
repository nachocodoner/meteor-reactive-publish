import { Meteor } from 'meteor/meteor';
import pg from 'pg';
import {
  ExternalCollection,
  postgresSource,
} from 'meteor/nachocodoner:reactive-publish-external';

const config = {
  connectionString:
    process.env.DATABASE_URL ||
    'postgresql://demo:local-demo@127.0.0.1:55432/demo',
  connectionTimeoutMillis: 5000,
  keepAlive: true,
};
const pool = new pg.Pool(config);
pool.on('error', (error) =>
  console.error('Idle PostgreSQL connection', error.message)
);
export const Tasks = new ExternalCollection(
  'external_tasks',
  postgresSource({
    table: 'tasks',
    columns: ['title', 'done', 'priority'],
    channel: 'tasks_changed',
    pool,
    createClient: () =>
      new pg.Client({
        ...config,
        application_name: 'tasks-publication-listener',
      }),
  })
);

// This example publishes public tasks. Private applications add trusted scope
// (such as this.userId) to the selector and declare publishable columns above.
Meteor.publish('tasks.open', function (limit = 3) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10)
    throw new Meteor.Error('invalid-limit');
  this.autorun(() =>
    Tasks.find({ done: false }, { sort: { priority: -1 }, limit })
  );
});
