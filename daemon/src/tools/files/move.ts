import { randomUUID } from 'node:crypto';
import { type BigIntStats, constants, lstatSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { link, lstat, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { XinuError, diskError } from '../../errors.ts';
import { openReal, pathError } from '../paths/open.ts';
import { folded, isSensitive } from '../paths/sensitive.ts';
import { copyTree, removeTree, requireNoStop } from './copy-tree.ts';
import { nameBeside, syncFolder } from './safe-write.ts';
import { digestOf } from './tree.ts';

FAULT: defineFaultPoints('move', ['move_before_name', 'move_after_name']);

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

const taken = (to: string): XinuError =>
  new XinuError('conflict', `there is something at ${to} already; choose another name`);
/** What a volume answers that has no second names for a file, as exFAT. */
const NO_LINKS: ReadonlySet<unknown> = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM']);
/**
 * Gives a plain file a free name. A rename would replace a file that came meanwhile; a second name for the same file does
 * not. Where there are none, the look and the rename follow each other with nothing in between. True: it still has its
 * first name as well.
 */
async function nameFile(from: string, to: string): Promise<boolean> {
  try {
    await link(from, to);
    return true;
  } catch (e) {
    if (!NO_LINKS.has(codeOf(e))) throw e;
  }
  if (lstatSync(to, { throwIfNoEntry: false }) !== undefined) throw taken(to);
  renameSync(from, to);
  return false;
}

/**
 * Takes the first name away, now that the file has its new one at `to`. The owner can have saved another file under it
 * since, so whatever has it gets a name that nobody knows first, and it goes only when `isMoved` says that it is what was
 * moved. Anything else goes back. All of that happens in one go, so that a kill leaves no file under the hidden name.
 */
async function letGo(from: string, to: string, isMoved: (now: BigIntStats) => boolean): Promise<void> {
  FAULT: await faultAt('move_after_name');
  const aside = join(dirname(from), `.${basename(from).slice(0, 60)}.${randomUUID()}.old`);
  try {
    renameSync(from, aside);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return;
    throw e;
  }
  if (isMoved(lstatSync(aside, { bigint: true }))) return unlinkSync(aside);
  let now = from;
  try {
    if (await nameFile(aside, from)) await unlink(aside);
  } catch {
    now = nameBeside(from, 'saved');
    renameSync(aside, now);
  }
  throw new XinuError(
    'outcome_unknown',
    `${to} holds what was moved, and ${now} is another file, which was saved meanwhile. Look at both`,
  );
}
/** Whether it is one more name of the file at `path`. */
function isNameOf(path: string, now: BigIntStats): boolean {
  const there = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return there !== undefined && there.ino === now.ino && there.dev === now.dev;
}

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
    if (lstatSync(to, { throwIfNoEntry: false }) !== undefined) throw taken(to);
    if (what.isDirectory()) await rename(from, to);
    else if (await nameFile(from, to)) await letGo(from, to, (now) => isNameOf(to, now));
    await syncFolder(dirname(to));
  } catch (e) {
    if (codeOf(e) === 'EXDEV') return acrossVolumes(from, to, stop);
    if (codeOf(e) === 'EEXIST' || codeOf(e) === 'ENOTEMPTY') throw taken(to);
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
  let hasBoth: boolean;
  let read: BigIntStats;
  try {
    await copyTree(from, temporary, stop);
    const file = await openReal(temporary, constants.O_RDONLY);
    try {
      await file.sync();
    } finally {
      await file.close();
    }
    read = await lstat(from, { bigint: true });
    if ((await digestOf(temporary)) !== (await digestOf(from)))
      throw new XinuError('tool_failed', 'the copy is not the same; nothing was moved');
    FAULT: await faultAt('move_before_name');
    // To read both can take long.
    requireNoStop(stop);
    hasBoth = await nameFile(temporary, to);
  } catch (e) {
    await removeTree(temporary);
    throw e instanceof XinuError ? e : diskError(e);
  }
  // From here on it is another name of the file that was moved.
  if (hasBoth) await unlink(temporary);
  await syncFolder(dirname(to));
  // To read it again would take long, and until then nobody would see it. A save since shows in its time.
  await letGo(from, to, (now) => now.size === read.size && now.mtimeNs === read.mtimeNs);
}
