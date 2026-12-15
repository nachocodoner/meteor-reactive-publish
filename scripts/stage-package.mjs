import { cpSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Meteor can include the repository's package.json despite .meteorignore.
export function stagePackage(destination) {
  mkdirSync(destination, { recursive: true });
  for (const file of [
    '.meteorignore',
    '.versions',
    'README.md',
    'package.js',
    'main.js',
    'remote.js',
    'lib',
    'index.d.ts',
    'index.native.d.ts',
    'remote.d.ts',
    'reactive-publish.d.ts',
    'package-types.json',
  ]) {
    cpSync(path.join(root, file), path.join(destination, file), {
      recursive: true,
    });
  }
}
