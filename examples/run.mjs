import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = process.cwd();
const root = fileURLToPath(new URL('../', import.meta.url));
const extension = path.join(root, 'extensions/external-sources');
const testing = process.argv[2] === 'test';
const packages = fs.mkdtempSync(
  path.join(tmpdir(), 'external-source-packages-')
);
process.on('exit', () => fs.rmSync(packages, { recursive: true, force: true }));
fs.symlinkSync(root, path.join(packages, 'reactive-publish'), 'dir');
const env = { ...process.env, METEOR_PACKAGE_DIRS: packages };
let command = 'meteor';
let args = ['run'];
const flags = process.argv.slice(3);
if (testing) {
  fs.symlinkSync(extension, path.join(packages, 'external-sources'), 'dir');
  const require = createRequire(path.join(root, 'package.json'));
  command = process.execPath;
  args = [require.resolve('@zodern/mtest'), '--once', '--package', extension];
  if (
    !flags.some((flag) => flag === '--release' || flag.startsWith('--release='))
  ) {
    const release = fs.readFileSync(path.join(app, '.meteor/release'), 'utf8');
    args.push('--release', release.trim().replace(/^METEOR@/, ''));
  }
  const chrome = [
    env.PUPPETEER_EXECUTABLE_PATH,
    require('puppeteer').executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ].find((p) => p && fs.existsSync(p));
  if (chrome) env.PUPPETEER_EXECUTABLE_PATH = chrome;
}
const child = spawn(command, [...args, ...flags], {
  // Running a release matrix from inside a demo can replace its npm runtime.
  cwd: testing ? packages : app,
  stdio: 'inherit',
  env,
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => child.kill(testing ? 'SIGINT' : signal));
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
