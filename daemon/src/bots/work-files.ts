import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { FRESH, oidOf, putFile } from './git/objects.ts';
import { HOME_FOLDERS, MAX_TEXT } from './home-paths.ts';

/** Why a file on the disk is none that we can take: it is a link, a folder, too large, or no text. */
export class NoPlainFile extends Error {}

/** The most bytes that a text of the greatest length can have. */
const MAX_BYTES = 4 * MAX_TEXT;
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
    const oid = oidOf('blob', this.#bytes(path));
    this.#seen.set(path, { stamp, oid });
    return oid;
  }

  text(path: string): string {
    const text = this.#bytes(path).toString('utf8');
    if (text.includes('\ufffd') || text.includes('\0')) throw new NoPlainFile(path);
    return text;
  }

  /** Does not follow a link, one that came a moment ago neither. */
  #bytes(path: string): Buffer {
    const file = openSync(join(this.#root, path), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      return readFileSync(file);
    } finally {
      closeSync(file);
    }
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

  /** Every file in the folders of `home/`, links and all else that is no folder included. Hidden ones are left out. */
  all(): string[] {
    const found: string[] = [];
    const walk = (folder: string): void => {
      for (const e of readdirSync(join(this.#root, folder), { withFileTypes: true })) {
        // Left by a write that a crash cut off. Nobody else writes here, so none is under way now.
        if (e.name.startsWith(FRESH)) rmSync(join(this.#root, folder, e.name), { force: true });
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

  write(path: string, data: Buffer): void {
    this.#folderOf(path);
    mkdirSync(dirname(join(this.#root, path)), { recursive: true, mode: 0o700 });
    putFile(join(this.#root, path), data);
  }

  /** Takes the folders with it that are empty then. */
  remove(path: string): void {
    this.#folderOf(path);
    rmSync(join(this.#root, path), { force: true });
    this.#seen.delete(path);
    for (let folder = dirname(path); folder.includes('/'); folder = dirname(folder)) {
      try {
        rmdirSync(join(this.#root, folder));
      } catch {
        return; // It holds something else, or is gone.
      }
    }
  }
}
