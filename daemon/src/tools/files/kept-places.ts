import { constants, lstatSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { XinuError, diskError } from '../../errors.ts';
import { isIn } from '../paths/guard.ts';
import type { Row, State, Why } from './kept-words.ts';
import { moveTo } from './move.ts';
import type { ToTrash } from './trash.ts';
import { treeDigest } from './tree.ts';

/** The rows that are no change of bytes: a move, something that a bot put there, and what went to the Trash. */
type Became = Pick<Row, 'state' | 'why'>;

export const isThere = (real: string): boolean => lstatSync(real, { throwIfNoEntry: false }) !== undefined;

/** Whether two rows are about the same file or folder, or one about something in that of the other. */
export function touchesSame(a: Row, b: Row): boolean {
  const of = (r: Row): string[] => [r.path, ...(r.movedTo === null ? [] : [r.movedTo])];
  return of(a).some((x) => of(b).some((y) => isIn(x, y) || isIn(y, x)));
}

/**
 * A copy of a file or folder with all that belongs to it, links as links. On the same disk of a Mac it shares its bytes
 * with the first one, so it takes no time and no room until one of them goes.
 */
export async function copyTree(
  from: string,
  to: string,
  o: { filter?: (path: string) => boolean } = {},
): Promise<void> {
  try {
    await cp(from, to, {
      ...{ recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true },
      ...{ preserveTimestamps: true, mode: constants.COPYFILE_FICLONE, ...o },
    });
  } catch (e) {
    await rm(to, { recursive: true, force: true });
    throw e instanceof XinuError ? e : diskError(e);
  }
}

/** Where the copy of something that goes to the Trash lies, by the id of its row. */
export const copyOf = (kept: string, row: Pick<Row, 'id' | 'path'>): string =>
  join(kept, String(row.id), basename(row.path));

/** Before it goes to the Trash. The Trash itself is closed to programs without a right to the whole disk. */
export async function keepCopy(kept: string, row: Row): Promise<void> {
  const copy = copyOf(kept, row);
  await mkdir(dirname(copy), { recursive: true, mode: 0o700 });
  await copyTree(row.path, copy);
  if ((await treeDigest(copy)) !== row.newDigest)
    throw new XinuError('conflict', `${row.path} has changed meanwhile. Nothing was moved`);
}

/** What the files say has become of the act, or null when nothing was done. */
export async function placeState(row: Row): Promise<Extract<State, 'written' | 'crossed'> | null> {
  if (row.kind === 'trash') return isThere(row.path) ? null : 'written';
  const at = row.kind === 'move' ? (row.movedTo ?? row.path) : row.path;
  if (!isThere(at)) return row.kind === 'move' && !isThere(row.path) ? 'crossed' : null;
  if (row.kind === 'move' && isThere(row.path)) return 'crossed';
  return (await treeDigest(at)) === row.newDigest ? 'written' : 'crossed';
}

/** Takes the act back. Nothing that stands there now is replaced, and nothing is deleted. Twice does no harm. */
export async function putPlaceBack(row: Row, o: { kept: string; toTrash: ToTrash }): Promise<Became> {
  const done: Became = { state: 'undone', why: null };
  const left = (why: Why): Became => ({ state: 'left', why });
  if (row.kind === 'made') {
    if (!isThere(row.path)) return done;
    if ((await treeDigest(row.path)) !== row.newDigest) return left('edited');
    await o.toTrash(row.path, new AbortController().signal);
    return done;
  }
  const from = row.kind === 'move' ? (row.movedTo ?? row.path) : copyOf(o.kept, row);
  if (isThere(row.path)) {
    if (row.kind === 'move') return isThere(from) ? left('taken') : done;
    return (await treeDigest(row.path)) === row.newDigest ? done : left('taken');
  }
  if (!isThere(from)) return { state: 'undo', why: row.kind === 'move' ? 'gone' : 'lost' };
  await mkdir(dirname(row.path), { recursive: true, mode: 0o700 });
  if (row.kind === 'move') await moveTo(from, row.path);
  else {
    // Under its own name there is never half of it, also after a kill.
    const beside = join(dirname(row.path), `.${basename(row.path).slice(0, 60)}.${row.id}.back`);
    await rm(beside, { recursive: true, force: true });
    await copyTree(from, beside);
    await moveTo(beside, row.path);
  }
  return done;
}
