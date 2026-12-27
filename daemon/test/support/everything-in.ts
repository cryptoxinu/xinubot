import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gitIn } from './real-git.ts';

/** Every byte below a data folder, or below a set that was opened, with the objects of git unpacked. */
export function everythingIn(root: string): string {
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'));
  return [...files, gitIn(join(root, 'home'), 'cat-file', '--batch-all-objects', '--batch')].join('\n');
}
