import { randomUUID } from 'node:crypto';
import { constants, lstatSync, readdirSync } from 'node:fs';
import { link, lstat, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { XinuError, diskError } from '../../errors.ts';
import { openReal, pathError } from '../paths/open.ts';
import { folded, isSensitive } from '../paths/sensitive.ts';
import { copyTree, removeTree } from './copy-tree.ts';
import { syncFolder } from './safe-write.ts';
import { digestOf } from './tree.ts';

const codeOf = (e: unknown): unknown => (e as { code?: unknown }).code;
const MOST_ENTRIES = 100_000;

/** How many files are in it, itself included; it throws for one that no tool may touch, and for a folder without end. */
export function countInside(real: string): number {
  let count = 0;
  const look = (path: string): void => {
    if (++count > MOST_ENTRIES) throw new XinuError('invalid_argument', `${real} holds too many files`);
    if (isSensitive(path))
      throw new XinuError('policy_blocked', `${real} holds something that no bot may touch`);
    if (lstatSync(path).isDirectory()) for (const name of readdirSync(path)) look(join(path, name));
  };
  try {
    look(real);
  } catch (e) {
    throw pathError(e, real);
  }
  return count;
}

/** How many bytes a copy of it takes, or null when it holds something that is no file, folder or link. */
export function sizeInside(real: string): number | null {
  const s = lstatSync(real);
  if (s.isFile()) return s.size;
  if (s.isSymbolicLink()) return 0;
  if (!s.isDirectory()) return null;
  let size = 0;
  for (const name of readdirSync(real)) {
    const inside = sizeInside(join(real, name));
    if (inside === null) return null;
    size += inside;
  }
  return size;
}

/** Whether these are two spellings of one name, on a disk where capitals make no difference. */
export function isSameEntry(a: string, b: string): boolean {
  if (a === b || dirname(a) !== dirname(b) || folded(a) !== folded(b)) return false;
  const [one, other] = [a, b].map((path) => lstatSync(path, { throwIfNoEntry: false }));
  const isOne = one !== undefined && one.ino === other?.ino && one.dev === other.dev;
  if (!isOne) return false;
  // Elsewhere both can be there, as two names of one file.
  const names = readdirSync(dirname(a));
  return !names.includes(basename(a)) || !names.includes(basename(b));
}
/** Whether it stands there under this very name, letter by letter. */
export const hasName = (path: string): boolean => readdirSync(dirname(path)).includes(basename(path));

/**
 * Moves a file or folder to a free name. At no moment is there none, and nothing that stands there is replaced. `stop`
 * ends the copy to another disk; what is done in one step is done.
 */
export async function moveTo(from: string, to: string, stop?: AbortSignal): Promise<void> {
  try {
    const what = await lstat(from);
    if (what.isSymbolicLink())
      throw new XinuError('invalid_argument', `${from} is a link; move what it leads to`);
    if (isSameEntry(from, to)) {
      await rename(from, to);
      if (!hasName(to))
        throw new XinuError(
          'tool_failed',
          'this disk keeps the capitals; give it another name first, then this one',
        );
      return;
    }
    if (lstatSync(to, { throwIfNoEntry: false }) !== undefined)
      throw new XinuError('conflict', `there is something at ${to} already; choose another name`);
    if (what.isDirectory()) await rename(from, to);
    else {
      // A rename would replace a file that came meanwhile; a second name for the same file does not.
      await link(from, to);
      await unlink(from);
    }
    await syncFolder(dirname(to));
  } catch (e) {
    if (codeOf(e) === 'EXDEV') return acrossVolumes(from, to, stop);
    if (codeOf(e) === 'EEXIST' || codeOf(e) === 'ENOTEMPTY')
      throw new XinuError('conflict', `there is something at ${to} already; choose another name`);
    throw e instanceof XinuError ? e : pathError(e, from);
  }
}

/** To another disk: a copy with all that belongs to it, whole and read back before the first one goes. For one file. */
export async function acrossVolumes(from: string, to: string, stop?: AbortSignal): Promise<void> {
  if ((await lstat(from)).isDirectory())
    throw new XinuError(
      'invalid_argument',
      'a folder is not moved to another disk; move its files one by one',
    );
  const temporary = join(dirname(to), `.${basename(to).slice(0, 60)}.${randomUUID()}.new`);
  try {
    await copyTree(from, temporary, stop);
    const file = await openReal(temporary, constants.O_RDONLY);
    try {
      await file.sync();
    } finally {
      await file.close();
    }
    if ((await digestOf(temporary)) !== (await digestOf(from)))
      throw new XinuError('tool_failed', 'the copy is not the same; nothing was moved');
    await link(temporary, to);
  } catch (e) {
    await removeTree(temporary);
    throw e instanceof XinuError ? e : diskError(e);
  }
  // From here on it is another name of the file that was moved.
  await unlink(temporary);
  await syncFolder(dirname(to));
  await unlink(from);
}
