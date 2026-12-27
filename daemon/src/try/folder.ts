import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { flushFolder } from '../bots/git/objects.ts';

const DAY = 24 * 60 * 60_000;
/** A second copy of all that is private does not stay for longer (R-569). */
export const TRY_MS = 7 * DAY;

/** `try/note.json`, written last: a copy without it is not whole and counts as none. */
export interface TryNote {
  v: 1;
  /** When the copy was made, and when it goes. */
  at: number;
  endsAt: number;
  /** The build that runs on it. */
  version: string;
  /** The build of Xinu Bot that made it. Where the two differ, the app of the newer one lies in `build`. */
  by: string;
  /** Of the data that it was made from. After a restore that is another one, and the copy goes. */
  epoch: number;
  /** Whether its bots may ask a model, and what that has cost, in millionths of a dollar. */
  model: boolean;
  spentMicro: number;
}

const isNote = (v: unknown): v is TryNote => {
  const n = v as Partial<TryNote> | null;
  return (
    n?.v === 1 &&
    typeof n.version === 'string' &&
    typeof n.by === 'string' &&
    typeof n.model === 'boolean' &&
    [n.at, n.endsAt, n.epoch, n.spentMicro].every((x) => Number.isSafeInteger(x))
  );
};

/** The try-out has one folder, and nothing of it lies anywhere else. */
export class TryFolder {
  readonly #root: string;
  /** Where the copy lies: a data folder of its own. */
  readonly data: string;
  /** Where Xinu Host lays the app of a newer build. */
  readonly build: string;
  /** The socket behind which the real daemon asks a model for it. */
  readonly door: string;
  readonly #note: string;

  constructor(root: string) {
    this.#root = join(root, 'try');
    this.data = join(this.#root, 'data');
    this.build = join(this.#root, 'build');
    this.door = join(this.#root, 'model.sock');
    this.#note = join(this.#root, 'note.json');
  }

  note(): TryNote | null {
    try {
      const n: unknown = JSON.parse(readFileSync(this.#note, 'utf8'));
      return isNote(n) ? n : null;
    } catch {
      return null;
    }
  }
  /** What a kill in the middle has left is none, and goes before a new one is made. A build that was just laid stays. */
  begin(): void {
    rmSync(this.#note, { force: true });
    rmSync(this.data, { recursive: true, force: true });
    mkdirSync(this.data, { recursive: true, mode: 0o700 });
  }
  /** An empty folder for a build. */
  beginBuild(): string {
    this.remove();
    mkdirSync(this.build, { recursive: true, mode: 0o700 });
    return this.build;
  }
  write(n: TryNote): void {
    writeFileSync(`${this.#note}.new`, JSON.stringify(n), { mode: 0o600, flush: true });
    renameSync(`${this.#note}.new`, this.#note);
    flushFolder(this.#root);
  }
  /** The note goes first, so that a kill in the middle leaves nothing that looks whole. True: there was something. */
  remove(): boolean {
    const wasThere = [this.data, this.build, this.#note].some((path) => existsSync(path));
    if (!existsSync(this.#root)) return false;
    rmSync(this.#note, { force: true });
    flushFolder(this.#root);
    rmSync(this.#root, { recursive: true, force: true });
    mkdirSync(this.#root, { mode: 0o700 });
    return wasThere;
  }
}
