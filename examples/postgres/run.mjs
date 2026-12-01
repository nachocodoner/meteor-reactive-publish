import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('.', import.meta.url));
const root = path.resolve(app, '../..');
const extension = path.join(root, 'extensions/external-sources');
const testing = process.argv[2] === 'test';
const packages = fs.mkdtempSync(
  path.join(tmpdir(), 'external-source-packages-')
);
process.on('exit', () => fs.rmSync(packages, { recursive: true, force: true }));
fs.symlinkSync(root, path.join(packages, 'reactive-publish'), 'dir');
fs.symlinkSync(extension, path.join(packages, 'external-sources'), 'dir');
const env = { ...process.env, METEOR_PACKAGE_DIRS: packages };
let command = 'meteor';
let args = ['run'];
if (testing) {
  const require = createRequire(path.join(root, 'package.json'));
  command = process.execPath;
  args = [require.resolve('@zodern/mtest'), '--once', '--package', extension];
  const chrome = [
    env.PUPPETEER_EXECUTABLE_PATH,
    require('puppeteer').executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ].find((p) => p && fs.existsSync(p));
  if (chrome) env.PUPPETEER_EXECUTABLE_PATH = chrome;
}
const child = spawn(command, [...args, ...process.argv.slice(3)], {
  cwd: app,
  stdio: 'inherit',
  env,
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => child.kill(testing ? 'SIGINT' : signal));
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
