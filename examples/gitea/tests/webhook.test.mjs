import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { issueWebhook } from '../server/webhook.mjs';

test('only signed issue deliveries from the configured repository invalidate the query', () => {
  const secret = 'test-secret';
  let changes = 0;
  const receive = issueWebhook('demo/tasks', secret, () => changes++);
  function deliver(body, { key = secret, event = 'issues' } = {}) {
    const signature = createHmac('sha256', key).update(body).digest('hex');
    const headers = { 'X-Gitea-Signature': signature, 'X-Gitea-Event': event };
    return receive(
      { body: Buffer.from(body), get: (name) => headers[name] },
      { sendStatus: (status) => status }
    );
  }
  const raw = '{ "repository": { "full_name": "demo/tasks" } }\n';
  assert.equal(deliver(raw, { key: 'different-secret' }), 401);
  assert.equal(deliver('{'), 400);
  assert.equal(deliver(raw, { event: 'push' }), 204);
  assert.equal(deliver(raw.replace('demo/tasks', 'demo/other')), 204);
  assert.equal(changes, 0);
  assert.equal(deliver(raw), 204);
  assert.equal(changes, 1);
});
