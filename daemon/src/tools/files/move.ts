import { randomUUID } from 'node:crypto';
import {
  type BigIntStats,
  constants,
  linkSync,
  lstatSync,
  readdirSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { lstat, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { XinuError, diskError } from '../../errors.ts';
import { openReal, pathError } from '../paths/open.ts';
import { folded, isSensitive } from '../paths/sensitive.ts';
import { copyTree, dropRules, removeTree, requireNoStop } from './copy-tree.ts';
import { nameBeside, syncFolder } from './safe-write.ts';
import { digestOf } from './tree.ts';

FAULT: defineFaultPoints('move', ['move_before_name', 'move_after_name']);

const codeOf = (e: unknown): unknown => (e as { code?: unknown }).code;
const MOST_ENTRIES = 100_000;

/**
 * How many files are in it, itself included; it throws for one that no tool may touch, for one that would get a guarded name
 * under one of the `names` of its new place, as `gh` in `.config`, and for a folder without end. `as`: the path that it is
 * judged and named by, where it stands under a name of ours until all of it is there.
 */
export function countInside(real: string, names: readonly string[] = [], as = real): number {
  let count = 0;
  const look = (path: string): void => {
    if (++count > MOST_ENTRIES) throw new XinuError('invalid_argument', `${as} holds too many files`);
    const inside = path.slice(real.length);
    if (isSensitive(as + inside))
      throw new XinuError('policy_blocked', `${as} holds something that no bot may touch`);
    if (names.some((name) => isSensitive(name + inside)))
      throw new XinuError(
        'policy_blocked',
        `something in ${as} would get a guarded name there; choose another place`,
      );
    if (lstatSync(path).isDirectory()) for (const name of readdirSync(path)) look(join(path, name));
  };
  try {
    look(real);
  } catch (e) {
    throw pathError(e, as);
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
function nameFile(from: string, to: string): boolean {
  try {
    linkSync(from, to);
    return true;
  } catch (e) {
    if (!NO_LINKS.has(codeOf(e))) throw e;
  }
  if (lstatSync(to, { throwIfNoEntry: false }) !== undefined) throw taken(to);
  renameSync(from, to);
  return false;
}

/** A file by its number and that of its disk. */
type Numbered = Pick<BigIntStats, 'ino' | 'dev'>;
const lookAt = (path: string): BigIntStats | undefined =>
  lstatSync(path, { bigint: true, throwIfNoEntry: false });
const isOne = (a: Numbered, b: Numbered): boolean => a.ino === b.ino && a.dev === b.dev;
/** Whether it is a name of this file. */
function isNameOf(path: string, file: Numbered): boolean {
  const there = lookAt(path);
  return there !== undefined && isOne(there, file);
}

/** Two files are there, and only the owner can say which one counts. `left` is where the one from the old place is. */
const unsure = (left: string, to: string, moved: Numbered): XinuError =>
  new XinuError(
    'outcome_unknown',
    isNameOf(to, moved)
      ? `${to} holds what was moved, and ${left} is another file, which was saved meanwhile. Look at both`
      : `${to} does not hold what was moved any more, so ${left} stays there. Look at both`,
  );

/**
 * Takes the first name away, now that `moved` stands at `to`. The owner can have saved another file under it since, so
 * whatever has it gets a name that nobody knows first, and it goes only when `isMoved` says that it is what was moved, and
 * when that still stands at `to`. Anything else goes back. All of it happens in one go, without a wait in between, so that
 * a kill leaves no file under the hidden name.
 */
function letGo(
  from: string,
  to: string,
  moved: Numbered,
  isMoved: (now: BigIntStats) => boolean = (now) => isOne(now, moved),
): void {
  const aside = join(dirname(from), `.${basename(from).slice(0, 60)}.${randomUUID()}.old`);
  try {
    renameSync(from, aside);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return;
    throw e;
  }
  if (isMoved(lstatSync(aside, { bigint: true })) && isNameOf(to, moved)) return unlinkSync(aside);
  throw unsure(putBack(aside, from), to, moved);
}
/** Gives it its name again, or one beside it where something has come to stand there. Answers which. */
function putBack(aside: string, from: string): string {
  try {
    if (nameFile(aside, from)) unlinkSync(aside);
    return from;
  } catch {
    const beside = nameBeside(from, 'saved');
    renameSync(aside, beside);
    return beside;
  }
}

/**
 * Ends a move on one disk that a kill has cut off while the file had both names: the first one goes. False: this is no
 * such thing, or the name could not go, and what is there stays as it is.
 */
export function finishMove(from: string, to: string): boolean {
  const moved = lookAt(from);
  // Two ways to write the path of one name lead to one file as well, and that has no second name.
  if (moved?.isFile() !== true || moved.nlink < 2n || !isNameOf(to, moved)) return false;
  try {
    letGo(from, to, moved);
    return true;
  } catch {
    return false;
  }
}

/**
 * Moves a file or folder to a free name. At no moment is there none, and nothing that stands there is replaced. `stop`
 * ends the copy to another disk; what is done in one step is done. `mayName` throws where it may not have the new name any
 * more: it is asked last of all, with nothing in between. `beside`: from `copyBeside`, for that copy.
 */
export async function moveTo(
  from: string,
  to: string,
  stop?: AbortSignal,
  mayName: () => void = () => undefined,
  beside?: string,
): Promise<void> {
  try {
    const what = await lstat(from);
    if (what.isSymbolicLink())
      throw new XinuError('invalid_argument', `${from} is a link; move what it leads to`);
    mayName();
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
    else if (nameFile(from, to)) {
      const moved = lstatSync(to, { bigint: true });
      FAULT: await faultAt('move_after_name');
      letGo(from, to, moved);
    }
    await syncFolder(dirname(to));
  } catch (e) {
    if (codeOf(e) === 'EXDEV') return acrossVolumes(from, to, stop, mayName, beside);
    if (codeOf(e) === 'EEXIST' || codeOf(e) === 'ENOTEMPTY') throw taken(to);
    throw e instanceof XinuError ? e : pathError(e, from);
  }
}

/** As far as size and time say it. A program that keeps files alike sets the time of its own to that of the other. */
const isSaidSame = (now: BigIntStats, read: BigIntStats): boolean =>
  now.size === read.size && now.mtimeNs === read.mtimeNs;
/** Nothing was done to it, for nobody can set the time of the last change of anything. */
const isUntouched = (now: BigIntStats, read: BigIntStats): boolean =>
  isSaidSame(now, read) && isOne(now, read) && now.ctimeNs === read.ctimeNs;
/** The file as it is now, when it still holds what was read. Null: it holds something else. */
async function stillHolds(path: string, read: BigIntStats, digest: string): Promise<BigIntStats | null> {
  const now = lookAt(path);
  if (now === undefined || isUntouched(now, read)) return now ?? read;
  // What cannot be read is no copy of it.
  if ((await digestOf(path).catch(() => null)) !== digest) return null;
  const then = lookAt(path);
  return then === undefined || isUntouched(then, now) ? now : null;
}

/**
 * The name of a copy beside its place until it is whole. No `.new`, for that can hold a save of the owner (`settle`).
 * Whoever wants it gone after a kill keeps this very name before there is anything of it (`dropCopy`).
 */
export const copyBeside = (to: string): string =>
  join(dirname(to), `.${basename(to).slice(0, 60)}.${randomUUID()}.copy`);

/**
 * Takes away what a kill has left of the copy that was to have this very name. The first file is where it was. Only one
 * file is ever copied so, and a folder there is none of ours. A second name of what was moved goes as a name alone.
 */
export async function dropCopy(copy: string): Promise<void> {
  const what = lstatSync(copy, { throwIfNoEntry: false });
  if (what?.isFile() !== true) return;
  if (what.nlink === 1) await dropRules(copy);
  await unlink(copy);
}

/** The first file cannot go, so the copy does, under each name that it has. What the owner has put there since stays. */
async function takeBack(names: readonly string[], copy: Numbered): Promise<void> {
  for (const name of names) {
    if (!isNameOf(name, copy)) continue;
    await dropRules(name);
    if (isNameOf(name, copy)) unlinkSync(name);
  }
}

/**
 * To another disk: a copy with all that belongs to it, whole and read back before the first one goes. For one file.
 * `mayName`: as for `moveTo`.
 */
export async function acrossVolumes(
  from: string,
  to: string,
  stop?: AbortSignal,
  mayName: () => void = () => undefined,
  temporary: string = copyBeside(to),
): Promise<void> {
  if ((await lstat(from)).isDirectory())
    throw new XinuError(
      'invalid_argument',
      'a folder is not moved to another disk; move its files one by one',
    );
  let hasBoth: boolean;
  let read: BigIntStats;
  let digest: string;
  let moved: BigIntStats;
  try {
    await copyTree(from, temporary, stop);
    const file = await openReal(temporary, constants.O_RDONLY);
    try {
      await file.sync();
    } finally {
      await file.close();
    }
    read = await lstat(from, { bigint: true });
    digest = await digestOf(temporary);
    if (digest !== (await digestOf(from)))
      throw new XinuError('tool_failed', 'the copy is not the same; nothing was moved');
    FAULT: await faultAt('move_before_name');
    // To read both can take long.
    requireNoStop(stop);
    mayName();
    hasBoth = nameFile(temporary, to);
    moved = lstatSync(to, { bigint: true });
  } catch (e) {
    await removeTree(temporary);
    throw e instanceof XinuError ? e : diskError(e);
  }
  const stays = async (): Promise<XinuError> => {
    await takeBack([temporary, to], moved);
    return new XinuError(
      'tool_failed',
      `${from} may not be deleted, so it was not moved. It is where it was`,
    );
  };
  // From here on it is another name of the file that was moved. A rule against deleting came along with the copy.
  if (hasBoth)
    await unlink(temporary).catch(async () => {
      throw await stays();
    });
  await syncFolder(dirname(to));
  FAULT: await faultAt('move_after_name');
  const last = await stillHolds(from, read, digest);
  if (last === null) throw unsure(from, to, moved);
  // A disk like exFAT can give a file another number with its other name. Then the time when it was made knows it.
  const isLast = (now: BigIntStats): boolean =>
    isSaidSame(now, last) && (isOne(now, last) || now.birthtimeNs === last.birthtimeNs);
  try {
    letGo(from, to, moved, isLast);
  } catch (e) {
    const now = lookAt(from);
    if (e instanceof XinuError || now === undefined || !isLast(now)) throw e;
    throw await stays();
  }
}
