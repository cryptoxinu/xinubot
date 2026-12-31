import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { folded } from '../paths/sensitive.ts';
import { isIn } from '../paths/guard.ts';
import { copyTree, removeTree, requireNoStop } from './copy-tree.ts';
import type { Row, State, Why } from './kept-words.ts';
import { copyBeside, finishMove, hasName, isSameEntry, moveTo } from './move.ts';
import { nameBeside } from './safe-write.ts';
import type { ToTrash } from './trash.ts';
import { treeDigest } from './tree.ts';

/** How long a copy may be read, on a disk that has other work too. */
const COPY_MS = 10 * 60_000;

const POINTS = ['kept_beside'] as const;
FAULT: defineFaultPoints('L42b', POINTS);

/** The rows that are no change of bytes: a move, something that a bot put there, and what went to the Trash. */
type Became = Pick<Row, 'state' | 'why'>;

export const isThere = (real: string): boolean => lstatSync(real, { throwIfNoEntry: false }) !== undefined;

/** A folder that a move made for what it brings. The number tells it from another one of the same name. */
export interface MadeFolder {
  path: string;
  ino: string;
}
const inodeOf = (path: string): string | undefined =>
  lstatSync(path, { bigint: true, throwIfNoEntry: false })?.ino.toString();

/**
 * Which thing stands at a path, whatever is in it: its number on the disk, and when it was made. The number of the disk
 * itself does not belong to it, for a disk that is taken off and comes back has another one.
 */
export function thingAt(path: string): string | null {
  const is = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return is === undefined ? null : `${is.ino}/${is.birthtimeNs}`;
}
/**
 * Whether it is still that thing. One of the two is enough: a program that saves by way of a new file gives that another
 * number and the old time, and a disk that keeps no such time says 0 for each.
 */
export function isThing(path: string, thingId: string | null): boolean {
  const [now, then] = [thingAt(path), thingId].map((id) => id?.split('/'));
  if (now === undefined || then === undefined) return false;
  return now[0] === then[0] || (now[1] === then[1] && now[1] !== '0');
}

/** Makes a folder with those above it, and says which of them were not there, the innermost first. */
export function makeFolders(path: string): MadeFolder[] {
  const first = mkdirSync(path, { recursive: true, mode: 0o700 });
  const made: MadeFolder[] = [];
  for (let at = path; first !== undefined && isIn(at, first); at = dirname(at))
    made.push({ path: at, ino: inodeOf(at) ?? '' });
  return made;
}

/** Takes away those that are still the same and empty. A folder that stays for any reason does no harm. */
export async function removeMade(folders: readonly MadeFolder[], log: Logger): Promise<void> {
  for (const { path, ino } of folders) {
    if (inodeOf(path) !== ino) return;
    try {
      await rmdir(path);
    } catch (e) {
      const { code } = e as { code?: unknown };
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST') log.error('files.made_folder', e, {});
      return;
    }
  }
}

const placesOf = (r: Row): string[] => [r.path, ...(r.movedTo === null ? [] : [r.movedTo])];
const touch = (some: readonly string[], others: readonly string[]): boolean =>
  some.some((x) => others.some((y) => isIn(x, y) || isIn(y, x)));

/** Whether two rows are about the same file or folder, or one about something in that of the other. */
export const touchesSame = (a: Row, b: Row): boolean => touch(placesOf(a), placesOf(b));
/** Whether a later row is about what this one left: of a move that is at its new place, and of the Trash nowhere. */
export const touchesNow = (later: Row, row: Row): boolean =>
  touch(placesOf(later), row.kind === 'trash' ? [] : [row.movedTo ?? row.path]);

/**
 * The folder of the copy that a row stands for. It never comes twice, for nobody waits until an old one is gone: after a
 * way back to an earlier database the ids come again, and the time does not.
 */
export const copyName = (row: Pick<Row, 'id' | 'createdAt'>): string => `${row.id}-${row.createdAt}`;
/** Where the copy of something that goes to the Trash lies. */
export const copyOf = (kept: string, row: Pick<Row, 'id' | 'createdAt' | 'path'>): string =>
  join(kept, copyName(row), basename(row.path));

/** Before it goes to the Trash. The Trash itself is closed to programs without a right to the whole disk. */
export async function keepCopy(
  kept: string,
  row: Pick<Row, 'id' | 'createdAt' | 'path' | 'newDigest'>,
  stop?: AbortSignal,
): Promise<void> {
  const folder = dirname(copyOf(kept, row));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  // The data folder may lie behind a link, and nothing is read through one.
  const copy = join(realpathSync.native(folder), basename(row.path));
  await copyTree(row.path, copy, stop);
  if ((await treeDigest(copy)) !== row.newDigest)
    throw new XinuError('conflict', `${row.path} has changed meanwhile. Nothing was moved`);
  requireNoStop(stop);
}

/** Whether the copy is there with all that was in it, for nobody but its maker has looked at it since. */
async function isWhole(kept: string, row: Row): Promise<boolean> {
  const copy = copyOf(kept, row);
  if (!isThere(copy)) return false;
  const real = join(realpathSync.native(dirname(copy)), basename(copy));
  return (await treeDigest(real, COPY_MS)) === row.newDigest;
}

/** What cannot be read in the time in which the first one was read is another one. */
const isSameTree = async (path: string, digest: string): Promise<boolean> =>
  (await treeDigest(path).catch(() => null)) === digest;

/** Whether what was to go to the Trash never went there. Else something new has its name, and Undo still needs the copy. */
async function isNotTrashed(row: Row, { kept, hasFailed }: PlaceParts): Promise<boolean> {
  if (!isThere(row.path)) return false;
  if (hasFailed || isThing(row.path, row.thingId)) return true;
  // Nothing goes before its copy is whole.
  return (await isSameTree(row.path, row.newDigest)) || !(await isWhole(kept, row));
}

interface PlaceParts {
  kept: string;
  /** The act said so itself. After a kill nobody can say it. */
  hasFailed: boolean;
}
/** What the files say has become of the act, or null when nothing was done. */
export async function placeState(
  row: Row,
  o: PlaceParts,
): Promise<Extract<State, 'written' | 'crossed'> | null> {
  if (row.kind === 'trash') return (await isNotTrashed(row, o)) ? null : 'written';
  const at = row.kind === 'move' ? (row.movedTo ?? row.path) : row.path;
  if (row.kind === 'move' && isSameEntry(row.path, at)) {
    if (!(await sameOriginal(row, at))) return 'crossed';
    return hasName(at) ? 'written' : null;
  }
  if (row.kind === 'move') finishMove(row.path, at);
  if (!isThere(at)) return row.kind === 'move' && !isThere(row.path) ? 'crossed' : null;
  if (row.kind === 'move' && isThere(row.path)) return 'crossed';
  return (await treeDigest(at)) === row.newDigest ? 'written' : 'crossed';
}

export interface BackParts {
  kept: string;
  toTrash: ToTrash;
  /** Remembers where something goes that stands in the way, before it goes there. */
  aside: (path: string) => void;
  /** Remembers the name of a copy beside its place before there is one, and forgets it once there is none. */
  beside: (path: string | null) => void;
}
/** Takes the act back. Nothing that stands there now is replaced, and nothing is deleted. Twice does no harm. */
export async function putPlaceBack(row: Row, o: BackParts): Promise<Became> {
  const done: Became = { state: 'undone', why: null };
  const left = (why: Why): Became => ({ state: 'left', why });
  if (row.kind === 'made') {
    if (!isThere(row.path)) return done;
    if ((await treeDigest(row.path)) !== row.newDigest) return left('edited');
    await o.toTrash(row.path, new AbortController().signal);
    return done;
  }
  if (row.kind === 'trash' && row.temporary !== null) await dropBeside(row.temporary, o);
  const from = row.kind === 'move' ? (row.movedTo ?? row.path) : copyOf(o.kept, row);
  if (
    row.kind === 'move' &&
    (isSameEntry(row.path, from) || folded(from) === folded(row.path)) &&
    isThere(from) &&
    !(await sameOriginal(row, from))
  )
    return left('edited');
  if (row.kind === 'move' && isSameEntry(row.path, from)) {
    if (!hasName(row.path)) await moveTo(from, row.path);
    return done;
  }
  // The same kill can come on the way back.
  if (row.kind === 'move' && finishMove(from, row.path)) return done;
  if (row.kind === 'move' && isThere(from) && !(await isWhatMoved(row, from))) {
    if (isThing(row.path, row.thingId)) return done;
    // Of a file nobody can say whether it is another one or the same, saved anew.
    return left(isFolder(from) ? 'moved' : 'edited');
  }
  if (isThere(row.path)) {
    const isGone = !isThere(from);
    // A kill can have come right after it went back. Else the owner has put it away, and this is another one.
    if ((row.kind === 'trash' || isGone) && (await treeDigest(row.path)) === row.newDigest) return done;
    if (isGone && row.kind === 'move') return left('moved');
    if (isGone || !isFolder(from)) return left('taken');
  }
  if (row.kind === 'move' && !isThere(from)) return { state: 'undo', why: 'gone' };
  // Before anything makes room for it: half of a folder is not what was there.
  if (row.kind === 'trash' && !(await isWhole(o.kept, row))) return { state: 'undo', why: 'lost' };
  if (isThere(row.path)) await putAside(row.path, o);
  await mkdir(dirname(row.path), { recursive: true, mode: 0o700 });
  if (row.kind === 'move') await moveBack(from, row.path, o);
  else await bringBack(from, row.path, o);
  return done;
}

/** By what it is, for the owner can have changed it since, and by what is in it, for a copy of it does as well. */
const sameOriginal = async (row: Row, at: string): Promise<boolean> =>
  row.thingId !== null &&
  thingAt(at) === row.thingId &&
  (await isSameTree(at, row.newDigest)) &&
  thingAt(at) === row.thingId;

const isWhatMoved = async (row: Row, at: string): Promise<boolean> =>
  row.thingId === null || isThing(at, row.thingId) || (await isSameTree(at, row.newDigest));

/** To another disk it goes by way of a copy, whose name stands in the row before there is anything of that name. */
async function moveBack(from: string, to: string, o: BackParts): Promise<void> {
  const beside = copyBeside(to);
  o.beside(beside);
  await moveTo(from, to, undefined, undefined, beside);
  o.beside(null);
}

/**
 * Under its own name there is never half of it, also after a kill. The name beside it is one that nothing of the owner
 * can have, and it stands in the row before there is anything of that name: only what is named there is ever removed.
 */
async function bringBack(from: string, to: string, o: BackParts): Promise<void> {
  const beside = join(dirname(to), `.${basename(to).slice(0, 60)}.${randomUUID()}.back`);
  o.beside(beside);
  try {
    await copyTree(from, beside);
    FAULT: await faultAt('kept_beside');
    await moveTo(beside, to);
  } finally {
    await dropBeside(beside, o);
  }
}
/** What a try left there. A second name of a file goes as a name, for its flags and rights are those of the file. */
async function dropBeside(path: string, o: BackParts): Promise<void> {
  const what = lstatSync(path, { throwIfNoEntry: false });
  if (what?.isFile() === true && what.nlink > 1) await rm(path);
  else await removeTree(path);
  o.beside(null);
}
const isFolder = (path: string): boolean => lstatSync(path).isDirectory();

/** What came to stand in the place of a folder makes room for it, with all that is in it. Nothing is lost by it. */
async function putAside(path: string, o: BackParts): Promise<void> {
  if (isFolder(path) && readdirSync(path).length === 0) return rmdir(path);
  const name = nameBeside(path, 'new');
  o.aside(name);
  await moveTo(path, name);
}
