import {
  type Stats,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { flushFolder } from '../bots/git/objects.ts';
import { XinuError } from '../errors.ts';
import { dataDir } from '../store/datadir.ts';

const DAY = 24 * 60 * 60_000;
/** A second copy of all that is private does not stay for longer (R-569). */
export const TRY_MS = 7 * DAY;

/** `try/note.json`, written last: a copy without it is not whole and counts as none. */
export interface TryNote {
  v: 1;
  /** Which copy this is. Its folder has this name, and no other copy ever has it. */
  id: string;
  /** When the copy was made, and when it goes. */
  at: number;
  endsAt: number;
  /** The build that runs on it. */
  version: string;
  /** The build of Xinu Bot that made it. Where the two differ, the app of the newer one lies in `build`. */
  by: string;
  /** Of the data that it was made from. After a restore that is another one, and the copy goes. */
  epoch: number;
  /** So many things had been forgotten for good when it was made. With one more, the copy goes. */
  forgotten: number;
  /** Whether its bots may ask a model, and what that has cost, in millionths of a dollar. */
  model: boolean;
  spentMicro: number;
  /** What the questions under way may cost at most. After a crash nobody knows, and it counts as spent. */
  heldMicro: number;
  /** The digest of the app of a newer build, as it was when Xinu Host had checked it. */
  laid?: string;
}

/** Short, as the whole path of a socket in it has a limit. */
const ID = /^[0-9a-f]{8}$/;
export const isTryId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

const isNote = (v: unknown): v is TryNote => {
  const n = v as Partial<TryNote> | null;
  return (
    n?.v === 1 &&
    isTryId(n.id) &&
    typeof n.version === 'string' &&
    typeof n.by === 'string' &&
    typeof n.model === 'boolean' &&
    (n.laid === undefined || typeof n.laid === 'string') &&
    [n.at, n.endsAt, n.epoch, n.forgotten, n.spentMicro, n.heldMicro].every((x) => Number.isSafeInteger(x))
  );
};

const changed = (what: string): XinuError =>
  new XinuError('tool_failed', `the folder of the try-out was changed: ${what}`, { reason: 'changed' });
const at = (path: string): Stats | undefined => lstatSync(path, { throwIfNoEntry: false });

/** The try-out has one folder, and nothing of it lies anywhere else. */
export class TryFolder {
  readonly #root: string;
  /** Where Xinu Host lays the app of a newer build. */
  readonly build: string;
  /** The socket behind which the real daemon asks a model for it. */
  readonly door: string;
  readonly #note: string;

  constructor(root: string) {
    this.#root = join(root, 'try');
    this.build = join(this.#root, 'build');
    this.door = join(this.#root, 'model.sock');
    this.#note = join(this.#root, 'note.json');
  }

  /** Where the copy with this id lies: a data folder of its own. */
  data(id: string): string {
    if (!isTryId(id)) throw new XinuError('invalid_argument', 'this is no copy');
    return join(this.#root, id);
  }

  note(): TryNote | null {
    try {
      const n: unknown = JSON.parse(readFileSync(this.#note, 'utf8'));
      return isNote(n) ? n : null;
    } catch {
      return null;
    }
  }

  /**
   * Before each start: the folder of the copy by its real name. What ran in it may have been a build that nobody knows
   * yet, so a link in the place of the folder or of its database is never followed, and no such copy starts again.
   */
  checked(id: string): string {
    if (at(this.#root)?.isDirectory() !== true) throw changed('it is no folder');
    // Nothing that ran in a copy could write here, so this name is true.
    const data = join(realpathSync(this.#root), id);
    if (at(this.data(id))?.isDirectory() !== true) throw changed('the copy is no folder');
    const { database } = dataDir(data);
    for (const path of [database, `${database}-wal`, `${database}-shm`]) {
      const s = at(path);
      if (s === undefined && path !== database) continue;
      if (s?.isFile() !== true || s.nlink !== 1) throw changed('its database is no file of its own');
    }
    return data;
  }

  /** What a kill in the middle has left is none, and goes before a new one is made. A build that was just laid stays. */
  begin(id: string): string {
    const data = this.data(id);
    rmSync(this.#note, { force: true });
    rmSync(data, { recursive: true, force: true });
    mkdirSync(this.#root, { recursive: true, mode: 0o700 });
    mkdirSync(data, { mode: 0o700 });
    return data;
  }
  /** An empty folder for a build. */
  beginBuild(): string {
    mkdirSync(this.#root, { recursive: true, mode: 0o700 });
    // Not recursive: it is a new one, or this fails.
    mkdirSync(this.build, { mode: 0o700 });
    return this.build;
  }
  write(n: TryNote): void {
    writeFileSync(`${this.#note}.new`, JSON.stringify(n), { mode: 0o600, flush: true });
    renameSync(`${this.#note}.new`, this.#note);
    flushFolder(this.#root);
  }

  /** Whether anything of a try-out is there, also a half of one. */
  isEmpty(): boolean {
    return !existsSync(this.#root) || readdirSync(this.#root).length === 0;
  }
  /**
   * Takes all of it away. The note goes first, so that a kill in the middle leaves nothing that looks whole. The system
   * does the rest beside the daemon, which goes on. It throws while something in it cannot go, such as an open image.
   */
  async remove(): Promise<void> {
    if (!existsSync(this.#root)) return;
    rmSync(this.#note, { force: true });
    flushFolder(this.#root);
    await rm(this.#root, { recursive: true, force: true });
    mkdirSync(this.#root, { mode: 0o700 });
  }
}
