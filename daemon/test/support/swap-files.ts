import { lstatSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { XinuError } from '../../src/errors.ts';
import type { Publication } from '../../src/tools/files/safe-write.ts';

/** What Xinu Host does in one step. Three do for a test, in which nobody else looks in between. */
export function swapFiles({ path, temporary, replaces }: Publication): void {
  if (path === temporary || dirname(path) !== dirname(temporary))
    throw new XinuError('invalid_argument', 'the two files are not in one folder');
  const isThere = (x: string): boolean => lstatSync(x, { throwIfNoEntry: false })?.isFile() === true;
  if (!isThere(temporary) || (replaces && !isThere(path)))
    throw new XinuError('not_found', 'one of the files is gone');
  if (!replaces) {
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined)
      throw new XinuError('conflict', 'something has this name already');
    return renameSync(temporary, path);
  }
  const third = `${temporary}.third`;
  renameSync(path, third);
  renameSync(temporary, path);
  renameSync(third, temporary);
}
