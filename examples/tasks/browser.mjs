import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

// Both examples use the same headless Chrome as the package tests.
const require = createRequire(new URL('../../package.json', import.meta.url));
const puppeteer = require('puppeteer');
export function launchBrowser() {
  const executablePath = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    puppeteer.executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ].find((p) => p && existsSync(p));
  return puppeteer.launch({ executablePath, args: ['--no-sandbox'] });
}

export function expectWindow(page, prefix, expected) {
  return page.waitForFunction(
    (ids, prefix) =>
      JSON.stringify(
        [...document.querySelectorAll('#tasks li')]
          .map((li) => li.dataset.id)
          .filter((id) => id.startsWith(prefix))
      ) === JSON.stringify(ids),
    { timeout: 10000 },
    expected,
    prefix
  );
}
