import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const staging = mkdtempSync(path.join(tmpdir(), 'reactive-publish-release-'));

// Meteor can include the repository's package.json despite .meteorignore.
const packageFiles = [
  '.meteorignore',
  '.versions',
  'README.md',
  'package.js',
  'main.js',
  'lib',
  'index.d.ts',
  'index.native.d.ts',
  'reactive-publish.d.ts',
  'package-types.json',
];

try {
  for (const file of packageFiles) {
    cpSync(path.join(root, file), path.join(staging, file), {
      recursive: true,
    });
  }

  const { status, error } = spawnSync(
    'meteor',
    ['publish', ...process.argv.slice(2)],
    { cwd: staging, stdio: 'inherit' }
  );
  if (error) throw error;
  process.exitCode = status ?? 1;
} finally {
  rmSync(staging, { recursive: true, force: true });
}
