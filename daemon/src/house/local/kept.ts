import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { ownFolder } from './folder.ts';

/** How a file was found: as it was left, damaged so that the copy before it is used, or with nothing left to use. */
export type Found = 'whole' | 'copy' | 'gone';

/**
 * A file of the house that a cut of the power cannot empty: it is on the disk before it takes the place of the one
 * before, and that one stays beside it as the last good copy.
 */
export class KeptFile {
  readonly #path: string;
  readonly #last: string;
  /** What lies at `#path` can be read, so it may become the copy. */
  #isGood = false;

  constructor(dir: string, name: string) {
    this.#path = join(dir, name);
    this.#last = `${this.#path}.last`;
  }

  /** What was written last and can be read. `value` is null when the file was never there, and when all of it is lost. */
  read<T>(parse: (text: string) => T): { value: T | null; found: Found } {
    const now = readOne(this.#path, parse);
    this.#isGood = 'value' in now;
    if ('value' in now) return { value: now.value, found: 'whole' };
    const before = readOne(this.#last, parse);
    if ('value' in before) return { value: before.value, found: 'copy' };
    return { value: null, found: now.isThere || before.isThere ? 'gone' : 'whole' };
  }

  /**
   * What cannot be read is put beside, and is there until the owner removes the house. That it is there also says that he
   * was told of it: nothing says it a second time.
   */
  setAside(): void {
    let isMoved = false;
    for (const path of [this.#last, this.#path]) {
      try {
        renameSync(path, `${path}.lost`);
        isMoved = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
    if (!isMoved && ownFolder(dirname(this.#path))) writeFileSync(`${this.#path}.lost`, '', { mode: 0o600 });
    this.#isGood = false;
  }
  get hasLost(): boolean {
    return existsSync(`${this.#path}.lost`) || existsSync(`${this.#last}.lost`);
  }

  /** False when the folder is gone: the house is being taken away. */
  write(text: string): boolean {
    const dir = dirname(this.#path);
    if (!ownFolder(dir)) return false;
    const file = openSync(`${this.#path}.new`, 'w', 0o600);
    try {
      writeSync(file, text);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    if (this.#isGood) {
      rmSync(this.#last, { force: true });
      linkSync(this.#path, this.#last);
    }
    renameSync(`${this.#path}.new`, this.#path);
    this.#isGood = true;
    const folder = openSync(dir, 'r');
    try {
      fsyncSync(folder);
    } finally {
      closeSync(folder);
    }
    return true;
  }

  remove(): void {
    for (const path of [this.#path, this.#last])
      for (const end of ['', '.new', '.lost']) rmSync(`${path}${end}`, { force: true });
    this.#isGood = false;
  }
}

function readOne<T>(path: string, parse: (text: string) => T): { value: T } | { isThere: boolean } {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { isThere: false };
    throw e;
  }
  try {
    return { value: parse(text) };
  } catch {
    // Cut off or emptied. What stands in it is not logged: nobody knows what it is.
    return { isThere: true };
  }
}
