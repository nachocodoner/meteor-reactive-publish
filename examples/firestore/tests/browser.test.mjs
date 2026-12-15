import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { db } from '../server/database.mjs';
import { launchBrowser, expectWindow } from '../../tasks/browser.mjs';

test('native Firestore query snapshots maintain the subscribed Minimongo window', async () => {
  const browser = await launchBrowser();
  const prefix = randomUUID();
  const docs = ['a', 'b', 'c', 'd'].map((suffix) =>
    db.collection('tasks').doc(prefix + suffix)
  );
  const inserted = db.collection('tasks').doc(prefix + 'new');
  const [a, b, c, d] = docs;
  try {
    // Populate before subscribing. The first snapshot must carry these rows.
    const batch = db.batch();
    docs.forEach((doc, i) =>
      batch.set(doc, { title: doc.id, done: false, priority: 100000 + i })
    );
    await batch.commit();
    const page = await browser.newPage();
    await page.goto(process.env.APP_URL || 'http://127.0.0.1:3000');
    const view = (...refs) =>
      expectWindow(
        page,
        prefix,
        refs.map((ref) => ref.id)
      );
    await view(d, c, b);
    await page.evaluate(() => {
      window.extraSubscription = window.Package.meteor.Meteor.subscribe(
        'tasks.open',
        4
      );
    });
    await view(d, c, b, a);
    await page.evaluate(() => window.extraSubscription.stop());
    await view(d, c, b);

    // Independent SDK writes. The Meteor app exposes only its read publication.
    await a.update({
      priority: 200000,
      title: 'Promoted from another process',
    });
    await view(a, d, c);
    await page.waitForFunction(
      () =>
        document.querySelector('#tasks li')?.textContent ===
        'Promoted from another process'
    );
    await a.update({ done: true });
    await view(d, c, b);
    await d.delete();
    await view(c, b);
    await inserted.set({ title: 'Live insert', done: false, priority: 300000 });
    await view(inserted, c, b);
  } finally {
    await browser.close();
    try {
      const cleanup = db.batch();
      for (const doc of [...docs, inserted]) cleanup.delete(doc);
      await cleanup.commit();
    } finally {
      await db.terminate();
    }
  }
});
