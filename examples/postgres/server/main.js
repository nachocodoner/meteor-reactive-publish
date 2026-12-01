import { publishOpenTasks } from './shared/publish';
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
    pool,
    createClient: () =>
      new pg.Client({
        ...config,
        application_name: 'tasks-publication-listener',
      }),
  })
);

publishOpenTasks(Tasks);
