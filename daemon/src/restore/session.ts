import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { Destination, Stored } from '../backup/destination.ts';
import { SealedPlace, type Worker, emptyFolders } from '../backup/place.ts';
import type { KeyBundle } from '../backup/recovery-key.ts';
import { digestOf } from '../backup/seal.ts';
import { isStoredName, requireStoredName } from '../backup/set.ts';
import { flushFolder } from '../bots/git/objects.ts';
import { XinuError, diskError } from '../errors.ts';

export const isSession = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);

const allOf = (root: string): string => join(root, 'restore', 'incoming');

/**
 * Where a person's own copy lies on its way back (R-725): a folder of its own for each session, on the volume of the
 * data. Until all of it was checked nothing else of the installation has heard of it, and to end it the folder goes.
 */
export const sessionAt = (root: string, id: string) => {
  if (!isSession(id)) throw new XinuError('invalid_argument', 'this names no session');
  const folder = join(allOf(root), id);
  return {
    folder,
    /** The one file that is on its way. */
    half: join(folder, 'half'),
    /** Whole and checked, under the names that they have at a place of backups. */
    copy: join(folder, 'copy'),
    /** What is sealed or opened for a moment. */
    work: join(folder, 'work'),
    about: join(folder, 'about.json'),
  };
};

/** Every session but this one goes. */
export function dropSessions(root: string, but?: string): void {
  const all = allOf(root);
  if (!existsSync(all)) return;
  if (but === undefined) rmSync(all, { recursive: true, force: true });
  else
    for (const name of readdirSync(all).filter((n) => n !== but))
      rmSync(join(all, name), { recursive: true, force: true });
}

/** Whose place the copy takes. The list of installations knows it by this id, and not by the one in the copy. */
export interface About {
  set: string;
  installId: string;
}
export function writeAbout(root: string, id: string, about: About): void {
  const { about: path } = sessionAt(root, id);
  try {
    const part = `${path}.part`;
    rmSync(part, { force: true });
    writeFileSync(part, JSON.stringify({ v: 1, ...about }), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(part, path);
    flushFolder(dirname(path));
  } catch (e) {
    throw diskError(e);
  }
}
export function readAbout(root: string, id: string): About {
  const lost = (): never => {
    throw new XinuError('tool_failed', 'the notes of the copy cannot be read', { reason: 'journal_damaged' });
  };
  try {
    const a = JSON.parse(readFileSync(sessionAt(root, id).about, 'utf8')) as Record<string, unknown>;
    const { v, set, installId } = a;
    if (v !== 1 || typeof set !== 'string' || typeof installId !== 'string') return lost();
    return { set, installId };
  } catch (e) {
    if (e instanceof XinuError) throw e;
    return lost();
  }
}

/** The checked files of a session, read like a place of backups. */
export function sessionPlace(o: {
  root: string;
  id: string;
  key: KeyBundle;
  worker: Worker;
  /** An empty folder for what is opened. */
  work?: string;
}): SealedPlace {
  const { copy, work } = sessionAt(o.root, o.id);
  const backup = o.work ?? work;
  emptyFolders(backup);
  return new SealedPlace({ to: new SessionFolder(copy), worker: o.worker, key: o.key, backup });
}

class SessionFolder implements Destination {
  readonly #root: string;
  constructor(root: string) {
    this.#root = root;
  }
  #at(name: string): string {
    return join(this.#root, requireStoredName(name));
  }

  stat(): ReturnType<Destination['stat']> {
    return Promise.resolve({ present: existsSync(this.#root), freeBytes: null, sameVolumeAsData: true });
  }
  list(prefix: string): ReturnType<Destination['list']> {
    return Promise.resolve(filesIn(this.#root).filter((f) => f.name.startsWith(prefix)));
  }
  remove(name: string): Promise<void> {
    rmSync(this.#at(name), { force: true });
    return Promise.resolve();
  }
  put(name: string, fromOutbox: string): Promise<Stored> {
    const to = this.#at(name);
    intoPlace(fromOutbox, to);
    return stored(to);
  }
  /** The same file under a second name, so that a large one takes no room twice. */
  get(name: string, toInbox: string): Promise<Stored> {
    const from = this.#at(name);
    if (!existsSync(from)) return Promise.reject(new XinuError('not_found', 'there is no such file'));
    linkSync(from, toInbox);
    return stored(toInbox);
  }
}
const stored = async (path: string): Promise<Stored> => ({
  sha256: await digestOf(path),
  size: statSync(path).size,
});

/** By name and size, those that are there under a name of ours. */
export function filesIn(root: string): { name: string; size: number }[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .map((path) => ({ name: relative(root, path), size: statSync(path).size }))
    .filter((f) => f.isStoredName(f.name));
}

/** By renaming, and on the disk when it returns. */
export function intoPlace(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  renameSync(from, to);
  flushFolder(dirname(to));
}
