import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { UpdateAdded } from '@xinu/proto';
import { flushFolder } from '../bots/git/objects.ts';
import type { HandWork } from '../bots/hand-work.ts';
import type { SqlDriver } from '../store/driver.ts';
import { sizeOf } from './folders.ts';

/**
 * What a way back to older data has taken the place of (R-542). It lies in `previous/aside/<id>/` whole, as the newer
 * build left it, and nothing deletes it but the owner's word: no time, no update, and no purge, of which they are told
 * instead.
 */
export interface AsideNote {
  v: 1;
  /** The time of the way back. It is the name of the folder too. */
  id: string;
  /** The build that wrote it. Without one nobody knows any more. */
  from?: string;
  /** From when on it has what the older data lacks. */
  dataFrom?: number;
  added: UpdateAdded;
  size: number;
  /** The owner has purged something since, which may still stand in here. */
  holdsPurged?: true;
}
const ID = /^\d{1,16}$/;
const NOTE = 'aside.json';
const HAND_WORK = 'hand-work.json';

const folderOf = (root: string): string => join(root, 'previous', 'aside');
export function asideOf(root: string, id: string): string {
  if (!ID.test(id)) throw new TypeError('this names nothing that was put aside');
  return join(folderOf(root), id);
}

export const writeAside = (root: string, note: AsideNote): void => put(asideOf(root, note.id), NOTE, note);
function put(folder: string, name: string, v: object): void {
  const path = join(folder, name);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  rmSync(`${path}.part`, { force: true });
  writeFileSync(`${path}.part`, JSON.stringify(v), { flag: 'wx', mode: 0o600, flush: true });
  renameSync(`${path}.part`, path);
  flushFolder(folder);
}

/** What was found in the `home/` that lies in this folder, for the words to the owner. */
export const writeHandWork = (folder: string, found: HandWork): void => put(folder, HAND_WORK, found);
/** Null: nobody has looked. */
export function handWorkIn(folder: string): HandWork | null {
  const path = join(folder, HAND_WORK);
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as HandWork) : null;
}

/** The newest first. One without a readable note is told all the same: it takes room, and it is the owner's. */
export function asidesIn(root: string): AsideNote[] {
  const folder = folderOf(root);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => ID.test(name))
    .sort((a, b) => Number(b) - Number(a))
    .map((id): AsideNote => {
      try {
        const note = JSON.parse(readFileSync(join(folder, id, NOTE), 'utf8')) as Partial<AsideNote> | null;
        if (note?.v === 1 && note.id === id && typeof note.added === 'object') return note as AsideNote;
      } catch {
        // It is counted anew below.
      }
      return { v: 1, id, added: {}, size: sizeOf(join(folder, id)) };
    });
}

/** Null: there is none of this name. Gives what this user of the Mac may not delete, by its path in it. All else goes. */
export function dropAside(root: string, id: string): string[] | null {
  const folder = asideOf(root, id);
  if (!existsSync(folder)) return null;
  const note = asidesIn(root).find((a) => a.id === id);
  const left = removeAll(folder);
  if (left.length > 0) {
    // It stays on the page, so that the owner can delete it once more when they have seen to it.
    if (note !== undefined) writeAside(root, { ...note, added: {}, size: sizeOf(folder) });
    return left.map((path) => relative(folder, path) || 'the folder itself');
  }
  flushFolder(dirname(folder));
  if (readdirSync(folderOf(root)).length === 0) rmSync(folderOf(root), { recursive: true, force: true });
  flushFolder(join(root, 'previous'));
  return [];
}
/** Gives what stays. A folder of ours without the right to look into it is opened first, and a link is never followed. */
function removeAll(path: string): string[] {
  if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() !== true)
    return isDone(() => {
      rmSync(path, { force: true });
    })
      ? []
      : [path];
  isDone(() => {
    chmodSync(path, 0o700);
  });
  let names: string[] = [];
  isDone(() => {
    names = readdirSync(path);
  });
  const left = names.flatMap((name) => removeAll(join(path, name)));
  if (left.length > 0) return left;
  return isDone(() => {
    rmdirSync(path);
  })
    ? []
    : [path];
}
function isDone(does: () => void): boolean {
  try {
    does();
    return true;
  } catch {
    return false;
  }
}

/** Marks all of them, and says whether one was not marked yet. */
export function notePurge(root: string): boolean {
  const open = asidesIn(root).filter((a) => a.holdsPurged !== true);
  for (const note of open) writeAside(root, { ...note, holdsPurged: true });
  return open.length > 0;
}

/** What is counted for the owner. `?1`: since when. A lane with a kind of things that the owner adds joins here. */
const COUNTS: Readonly<Record<keyof UpdateAdded, string>> = {
  messages: 'SELECT count(*) AS n FROM messages WHERE created_at >= ?1',
  files: 'SELECT count(DISTINCT sha256) AS n FROM file_refs WHERE created_at >= ?1',
  vault: "SELECT count(*) AS n FROM vault_items WHERE created_at >= ?1 AND state <> 'removed'",
  house: 'SELECT count(*) AS n FROM house_devices WHERE created_at >= ?1',
  devices: "SELECT count(*) AS n FROM devices WHERE created_at >= ?1 AND state = 'enrolled'",
};
/**
 * What came since then into a database that may be of a newer build. A kind that it keeps in another way cannot be
 * counted and is left out, which is not the same as none.
 */
export function addedSince(r: Pick<SqlDriver, 'prepare'>, since: number): UpdateAdded {
  const added: UpdateAdded = {};
  for (const [kind, sql] of Object.entries(COUNTS) as [keyof UpdateAdded, string][]) {
    try {
      added[kind] = Number(r.prepare(sql).get([since])?.['n']);
    } catch {
      // Another schema.
    }
  }
  return added;
}
