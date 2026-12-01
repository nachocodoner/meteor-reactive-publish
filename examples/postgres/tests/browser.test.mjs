import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { launchBrowser, expectWindow } from '../../tasks/browser.mjs';
import test from 'node:test';
import pg from 'pg';

test('external SQL reaches browser Minimongo, maintains the window and releases overlapping subscriptions', async () => {
  const url = process.env.APP_URL || 'http://127.0.0.1:3000';
  const client = new pg.Client({
    connectionString:
      process.env.DATABASE_URL ||
      'postgresql://demo:local-demo@127.0.0.1:55432/demo',
  });
  const browser = await launchBrowser();
  const prefix = randomUUID();
  const ids = ['a', 'b', 'c', 'd'].map((suffix) => prefix + suffix);
  try {
    await client.connect();
    const page = await browser.newPage();
    await page.goto(url);
    await page.waitForFunction(
      () =>
        document.getElementById('status')?.textContent ===
        'Top three by priority'
    );
    const view = (expected) => expectWindow(page, prefix, expected);
    for (const [index, id] of ids.entries()) {
      await client.query(
        'INSERT INTO public.tasks(id, title, priority) VALUES ($1,$2,$3)',
        [id, 'SQL row ' + index, 100000 + index]
      );
    }
    await view([ids[3], ids[2], ids[1]]);
    await page.evaluate(() => {
      window.extraSubscription = window.Package.meteor.Meteor.subscribe(
        'tasks.open',
        4
      );
    });
    await view([ids[3], ids[2], ids[1], ids[0]]);
    await page.evaluate(() => window.extraSubscription.stop());
    await view([ids[3], ids[2], ids[1]]);
    await client.query('UPDATE public.tasks SET done=true WHERE id=$1', [
      ids[2],
    ]);
    await view([ids[3], ids[1], ids[0]]);
    await client.query(
      'UPDATE public.tasks SET done=false, priority=200000, title=$2 WHERE id=$1',
      [ids[2], 'Back from SQL']
    );
    await view([ids[2], ids[3], ids[1]]);
    assert.equal(
      await page.$eval('#tasks li', (li) => li.textContent),
      'Back from SQL'
    );
    await client.query('DELETE FROM public.tasks WHERE id=$1', [ids[2]]);
    await view([ids[3], ids[1], ids[0]]);
    await page.close();
    const deadline = Date.now() + 30000;
    while (
      (
        await client.query(
          "SELECT 1 FROM pg_stat_activity WHERE application_name='tasks-publication-listener'"
        )
      ).rowCount
    ) {
      if (Date.now() > deadline)
        throw new Error(
          'Expected the last demo subscriber to release the PostgreSQL listener'
        );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    await browser.close();
    try {
      await client.query('DELETE FROM public.tasks WHERE id=ANY($1::text[])', [
        ids,
      ]);
    } finally {
      await client.end();
    }
  }
});
