import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { issueWebhook } from '../server/webhook.mjs';

test('only signed issue deliveries from the configured repository invalidate the query', async () => {
  const secret = 'test-secret';
  let changes = 0;
  let saved = Promise.resolve();
  const receive = issueWebhook('demo/tasks', secret, async () => {
    changes++;
    await saved;
  });
  let statusSent;
  function deliver(body, { key = secret, event = 'issues' } = {}) {
    const signature = createHmac('sha256', key).update(body).digest('hex');
    const headers = { 'X-Gitea-Signature': signature, 'X-Gitea-Event': event };
    return receive(
      { body: Buffer.from(body), get: (name) => headers[name] },
      { sendStatus: (status) => (statusSent = status) }
    );
  }
  const raw = '{ "repository": { "full_name": "demo/tasks" } }\n';
  assert.equal(await deliver(raw, { key: 'different-secret' }), 401);
  assert.equal(await deliver('{'), 400);
  assert.equal(await deliver(raw, { event: 'push' }), 204);
  assert.equal(await deliver(raw.replace('demo/tasks', 'demo/other')), 204);
  assert.equal(changes, 0);
  let confirm;
  saved = new Promise((resolve) => {
    confirm = resolve;
  });
  statusSent = undefined;
  const delivery = deliver(raw);
  assert.equal(changes, 1);
  await Promise.resolve();
  assert.equal(statusSent, undefined);
  confirm();
  assert.equal(await delivery, 204);
  statusSent = undefined;
  saved = Promise.reject(new Error('revision write failed'));
  await assert.rejects(deliver(raw), /revision write failed/);
  assert.equal(statusSent, undefined);
});
