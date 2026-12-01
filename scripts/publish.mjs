import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stagePackage } from './stage-package.mjs';

const staging = mkdtempSync(path.join(tmpdir(), 'reactive-publish-release-'));

try {
  stagePackage(staging);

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
