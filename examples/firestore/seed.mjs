import { db } from './server/database.mjs';
try {
  const tasks = db.collection('tasks');
  const batch = db.batch();
  batch.set(tasks.doc('first'), {
    title: 'Inspect the publication',
    done: false,
    priority: 10,
  });
  batch.set(tasks.doc('second'), {
    title: 'Edit a Firestore document',
    done: false,
    priority: 5,
  });
  await batch.commit();
} finally {
  await db.terminate();
}
