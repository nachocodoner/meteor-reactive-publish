import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Provision only the disposable Gitea service started by npm run service.
const api = 'http://127.0.0.1:3309/api/v1';
const repo = '/repos/demo/tasks';
const callback = 'http://127.0.0.1:3310/hooks/gitea';
const local = path.resolve('.local');
const password = 'local-demo-only';
if ((await fetch(api + '/users/demo')).status === 404) {
  execFileSync(
    'gitea',
    [
      '--work-path',
      local,
      '--config',
      path.join(local, 'app.ini'),
      'admin',
      'user',
      'create',
      '--username',
      'demo',
      '--email',
      'demo@example.test',
      '--password',
      password,
      '--must-change-password=false',
    ],
    { stdio: 'inherit' }
  );
}
async function request(method, route, body) {
  const res = await fetch(api + route, {
    method,
    headers: {
      Authorization:
        'Basic ' + Buffer.from('demo:' + password).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok)
    throw new Error(method + ' ' + route + ' returned ' + res.status);
  return res.json();
}
if ((await fetch(api + repo)).status === 404) {
  await request('POST', '/user/repos', { name: 'tasks', private: false });
  await request('POST', repo + '/issues', { title: 'Inspect the webhook' });
}
const settings = path.join(local, 'settings.json');
try {
  writeFileSync(
    settings,
    JSON.stringify({ giteaWebhookSecret: randomBytes(32).toString('hex') }),
    { flag: 'wx', mode: 0o600 }
  );
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const { giteaWebhookSecret: secret } = JSON.parse(
  readFileSync(settings, 'utf8')
);
const hooks = await request('GET', repo + '/hooks');
const hook = hooks.find((entry) => entry.config.url === callback);
const config = { url: callback, content_type: 'json', secret };
await request(
  hook ? 'PATCH' : 'POST',
  repo + '/hooks' + (hook ? '/' + hook.id : ''),
  { type: 'gitea', config, events: ['issues'], active: true }
);
console.log('Public demo repository and signed issue webhook are ready.');
