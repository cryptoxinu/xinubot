import { randomUUID } from 'node:crypto';
import {
  type Dirent,
  closeSync,
  constants,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { filesBelow, isAway } from '../store/datadir.ts';
import { FRESH, flushFolder, freshFile, oidOf } from './git/objects.ts';
import { HOME_FOLDERS, MAX_TEXT } from './home-paths.ts';

FAULT: defineFaultPoints('home-files', ['home_aside']);

/** Why a file on the disk is none that we can take: it is a link, a folder, too large, or no text. */
export class NoPlainFile extends Error {}

/** The most bytes that a text of the greatest length can have. */
const MAX_BYTES = 4 * MAX_TEXT;
/**
 * Where a file lies once ours took its place, until a look finds that nobody wrote into it since: an editor may still
 * hold it open. Below it a folder for each, `<the blob it held>.<the blob that took its place>.<any>`, and then its path.
 * The name ends with `.done` once the new file stands there: without it a crash came between the two.
 */
const REPLACED = `${FRESH}replaced`;
const NONE = '-';
const DONE = '.done';
/** Like the temporary files it stays out of Git, but the bot keeps this one. */
export const PICTURE_FILE = `${FRESH}picture.jpg`;

/** A file that was moved out of the way. */
export interface Replaced {
  path: string;
  /** Where it lies now. */
  at: string;
  before: string;
  after: string;
  isDone: boolean;
}
interface Seen {
  stamp: string;
  oid: string;
}

/** The files of `home/` as the owner sees them. They are a copy: what counts is the commit in the database. */
export class WorkFiles {
  readonly #root: string;
  /** What each file held when it was last read, so that a look at all of them reads only what changed. */
  readonly #seen = new Map<string, Seen>();

  constructor(root: string) {
    this.#root = root;
  }

  /** The blob that a file has, null when there is none. Throws `NoPlainFile`. */
  oidAt(path: string): string | null {
    if (!this.#folderOf(path)) return null;
    const s = lstatSync(join(this.#root, path), { throwIfNoEntry: false, bigint: true });
    if (s === undefined) return null;
    if (!s.isFile() || s.size > MAX_BYTES) throw new NoPlainFile(path);
    const stamp = [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(' ');
    const seen = this.#seen.get(path);
    if (seen?.stamp === stamp) return seen.oid;
    const oid = oidOf('blob', bytesAt(join(this.#root, path)));
    this.#seen.set(path, { stamp, oid });
    return oid;
  }

  text(path: string): string {
    return textOf(bytesAt(join(this.#root, path)), path);
  }

  /** False when a folder on the way is missing. A link on the way is refused. */
  #folderOf(path: string): boolean {
    const parts = path.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const s = lstatSync(join(this.#root, ...parts.slice(0, i)), { throwIfNoEntry: false });
      if (s === undefined) return false;
      if (!s.isDirectory()) throw new NoPlainFile(path);
    }
    return true;
  }

  /**
   * Every file in the folders of `home/`, links and all else that is no folder included. One that cannot be opened stands
   * for all that is in it. Hidden ones are left out.
   */
  all(): string[] {
    const found: string[] = [];
    const walk = (folder: string): void => {
      let entries: Dirent[] = [];
      try {
        entries = readdirSync(join(this.#root, folder), { withFileTypes: true });
      } catch (e) {
        if (!isAway(e)) found.push(folder);
      }
      for (const e of entries) {
        // Left by a write that a crash cut off. Nobody else writes here, so none is under way now.
        if (e.name.startsWith(FRESH) && e.name !== PICTURE_FILE) dropLeft(join(this.#root, folder, e.name));
        if (e.name.startsWith('.')) continue;
        const path = `${folder}/${e.name}`;
        if (e.isDirectory()) walk(path);
        else found.push(path);
      }
    };
    for (const folder of HOME_FOLDERS) {
      const s = lstatSync(join(this.#root, folder), { throwIfNoEntry: false });
      if (s?.isDirectory() === true) walk(folder);
      else if (s !== undefined) found.push(folder);
    }
    return found.sort();
  }

  /**
   * Makes the file say this, or takes it away for null, when it holds what `expected` names. The file that was there is
   * first moved aside and only then compared, so that nothing which somebody writes meanwhile is ever lost.
   */
  replace(path: string, expected: string | null, data: Buffer | null): void {
    if (this.oidAt(path) !== expected) return;
    const place = join(this.#root, path);
    if (data !== null) mkdirSync(dirname(place), { recursive: true, mode: 0o700 });
    const fresh = data === null ? null : freshFile(place, data);
    try {
      const aside = expected === null ? null : this.#moveAside(path, expected, data);
      if (expected !== null && aside === null) return;
      FAULT: fault('home_aside');
      if (fresh !== null) this.#putIn(fresh, place);
      if (aside !== null) this.#done(aside);
    } finally {
      if (fresh !== null) rmSync(fresh, { force: true });
    }
    if (data === null) this.#removeEmpty(path);
    else flushFolder(dirname(place));
  }

  /** Null when it is no longer the file that was to be replaced: then it stands in its place again. */
  #moveAside(path: string, before: string, data: Buffer | null): Replaced | null {
    const after = data === null ? NONE : oidOf('blob', data);
    const at = join(this.#root, REPLACED, `${before}.${after}.${randomUUID()}`, path);
    mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
    try {
      renameSync(join(this.#root, path), at);
    } catch (e) {
      this.#drop(at, path);
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    const aside = { path, at, before, after, isDone: data === null };
    return this.#restore(aside) ? null : aside;
  }
  #done(r: Replaced): void {
    const folder = r.at.slice(0, -r.path.length - 1);
    if (!r.isDone && !folder.endsWith(DONE)) renameSync(folder, `${folder}${DONE}`);
  }

  /** Ends what a crash cut off between the old file and the new one. `body`: what a blob holds, null when it is gone. */
  finish(body: (oid: string) => Buffer | null): void {
    for (const r of this.replaced()) {
      if (r.isDone || this.#restore(r)) continue;
      const place = join(this.#root, r.path);
      if (lstatSync(place, { throwIfNoEntry: false }) === undefined) {
        const fresh = freshFile(place, body(r.after) ?? bytesAt(r.at));
        try {
          this.#putIn(fresh, place);
        } finally {
          rmSync(fresh, { force: true });
        }
        flushFolder(dirname(place));
      }
      this.#done(r);
    }
  }

  /** Puts a file back that somebody wrote to. When another stands there by now, both are kept. */
  #restore(r: Replaced): boolean {
    if (this.#oidOf(r) === r.before) return false;
    const place = join(this.#root, r.path);
    const isFile = lstatSync(r.at).isFile();
    if (isFile ? this.#putIn(r.at, place) : lstatSync(place, { throwIfNoEntry: false }) === undefined) {
      if (!isFile) renameSync(r.at, place);
      this.forget(r);
    }
    return true;
  }

  /** Gives a file its name, unless one of that name came first. */
  #putIn(from: string, place: string): boolean {
    try {
      linkSync(from, place);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    }
  }

  /** Whether a crash cut this change off after the old file was moved. Afterwards the file may be written as a new one. */
  wasCutOff(path: string, before: string, after: string | null): boolean {
    const cut = this.replaced().find(
      (r) => !r.isDone && r.path === path && r.before === before && r.after === (after ?? NONE),
    );
    return cut !== undefined && !this.#restore(cut);
  }

  /** The files that were moved aside. */
  replaced(): Replaced[] {
    const root = join(this.#root, REPLACED);
    if (lstatSync(root, { throwIfNoEntry: false })?.isDirectory() !== true) return [];
    return readdirSync(root).flatMap((name) => {
      const [before = '', after = ''] = name.split('.');
      const isDone = name.endsWith(DONE) || after === NONE;
      return filesBelow(join(root, name)).map(({ path: at }) => ({
        ...{ path: relative(join(root, name), at), at, before, after, isDone },
      }));
    });
  }
  /** What somebody wrote into it since, null when nobody did. Throws `NoPlainFile`. */
  writtenSince(r: Replaced): string | null {
    const oid = this.#oidOf(r);
    if (oid === null) throw new NoPlainFile(r.path);
    return oid === r.before ? null : textOf(bytesAt(r.at), r.path);
  }
  #oidOf({ at }: Replaced): string | null {
    const s = lstatSync(at);
    return s.isFile() && s.size <= MAX_BYTES ? oidOf('blob', bytesAt(at)) : null;
  }
  /**
   * Puts other words in the place of what somebody wrote, `written`, unless it changed again since: into the file, and
   * into one that ours has replaced, where they are then what somebody wrote into it.
   */
  reword(path: string, written: string, text: string): void {
    for (const r of this.replaced())
      if (r.path === path && r.before !== written && this.#oidOf(r) === written) writeFileSync(r.at, text);
    try {
      this.replace(path, written, Buffer.from(text));
    } catch (e) {
      // Another thing has that name by now.
      if (!(e instanceof NoPlainFile)) throw e;
    }
  }
  forget({ at, path }: Replaced): void {
    this.#drop(at, path);
  }
  /** Those that nobody wrote to. A purge must leave none of them. */
  forgetUntouched(): void {
    for (const r of this.replaced()) if (this.#oidOf(r) === r.before) this.forget(r);
  }
  /** With the folder made for it, and the one of all of them when it is the last. */
  #drop(at: string, path: string): void {
    rmSync(at.slice(0, -path.length), { recursive: true, force: true });
    removeEmptyFolder(join(this.#root, REPLACED));
  }

  /** Takes the folders with it that are empty now. */
  #removeEmpty(path: string): void {
    this.#seen.delete(path);
    for (let folder = dirname(path); folder.includes('/'); folder = dirname(folder))
      if (!removeEmptyFolder(join(this.#root, folder))) return;
  }
}

/** Nobody ever reads it, so it may stay in a folder in which nothing can be changed. */
function dropLeft(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // The next look tries it again.
  }
}

/** False when it holds something, or is gone. */
function removeEmptyFolder(path: string): boolean {
  try {
    rmdirSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Does not follow a link, one that came a moment ago neither. */
function bytesAt(path: string): Buffer {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return readFileSync(file);
  } finally {
    closeSync(file);
  }
}
function textOf(bytes: Buffer, path: string): string {
  const text = bytes.toString('utf8');
  if (text.includes('\ufffd') || text.includes('\0')) throw new NoPlainFile(path);
  return text;
}
