import { FieldPath } from '@google-cloud/firestore';
import {
  ExternalCollection,
  firestoreSource,
} from 'meteor/nachocodoner:reactive-publish/external';
import { db } from './database.mjs';
import { publishOpenTasks } from './shared/publish';

const Tasks = new ExternalCollection(
  'external_tasks',
  firestoreSource({
    query(selector, options) {
      // This demo supports the public tasks query used by both applications.
      if (
        Object.keys(selector).length !== 1 ||
        typeof selector.done !== 'boolean' ||
        Object.keys(options).some((key) => !['sort', 'limit'].includes(key)) ||
        Object.keys(options.sort || {}).length !== 1 ||
        options.sort.priority !== -1 ||
        !Number.isInteger(options.limit) ||
        options.limit < 1 ||
        options.limit > 10
      )
        throw new Error(
          'Expected a done filter, descending priority and a limit of 1 to 10'
        );
      return db
        .collection('tasks')
        .where('done', '==', selector.done)
        .orderBy('priority', 'desc')
        .orderBy(FieldPath.documentId(), 'asc')
        .limit(options.limit);
    },
    mapDocument(doc) {
      const row = { _id: doc.id };
      for (const key of ['title', 'done', 'priority']) {
        const value = doc.get(key);
        if (value !== undefined) row[key] = value;
      }
      return row;
    },
  })
);
publishOpenTasks(Tasks);
