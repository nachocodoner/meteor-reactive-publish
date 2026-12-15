import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { launchBrowser } from '../../tasks/browser.mjs';

const api = 'http://127.0.0.1:3309/api/v1/repos/demo/tasks/issues';
async function write(method, route, fields) {
  const res = await fetch(api + route, {
    method,
    headers: {
      Authorization:
        'Basic ' + Buffer.from('demo:local-demo-only').toString('base64'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(fields),
  });
  assert.ok(res.ok, method + ' ' + route + ' returned ' + res.status);
  if (res.status !== 204) return res.json();
}

test('real Gitea webhooks update an open Meteor subscription through Minimongo', async () => {
  const browser = await launchBrowser();
  const prefix = 'Webhook test ' + randomUUID();
  const ids = [];
  async function create(title) {
    const { number } = await write('POST', '', { title });
    ids.push(number);
    return number;
  }
  try {
    const initial = await create(prefix + ' initial');
    const page = await browser.newPage();
    await page.goto(process.env.APP_URL || 'http://127.0.0.1:3310');
    function expectIssue(number, title) {
      return page.waitForFunction(
        (id, text) => {
          const row = document.querySelector(
            '#issues li[data-id="' + id + '"]'
          );
          return text === null
            ? !row
            : row?.textContent === '#' + id + ' ' + text;
        },
        { timeout: 15000 },
        number,
        title
      );
    }
    await expectIssue(initial, prefix + ' initial');
    const unsigned = await fetch('http://127.0.0.1:3310/hooks/gitea', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(unsigned.status, 401);
    const live = await create(prefix + ' opened');
    await expectIssue(live, prefix + ' opened');
    await write('PATCH', '/' + live, { title: prefix + ' renamed' });
    await expectIssue(live, prefix + ' renamed');
    await write('PATCH', '/' + live, { state: 'closed' });
    await expectIssue(live, null);
    await write('PATCH', '/' + live, { state: 'open' });
    await expectIssue(live, prefix + ' renamed');
    const first = await page.$eval('#issues li', (li) => li.dataset.id);
    assert.equal(first, String(live));
    const third = await create(prefix + ' third');
    await expectIssue(third, prefix + ' third');
    const newest = await create(prefix + ' newest');
    await expectIssue(newest, prefix + ' newest');
    await expectIssue(initial, null);
    await write('DELETE', '/' + newest);
    ids.pop();
    await expectIssue(newest, null);
    await expectIssue(initial, prefix + ' initial');
  } finally {
    try {
      for (const id of ids) await write('DELETE', '/' + id);
    } finally {
      await browser.close();
    }
  }
});
