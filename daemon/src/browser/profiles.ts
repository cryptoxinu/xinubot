import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface ProfilesParts {
  /** `profiles` of the data folder. */
  folder: string;
  /**
   * Ends whatever is at work on it and takes the folder away: of a space, or `space/account`. `shared`: of a space only what
   * is not in the folder of an account.
   */
  clear(key: string, o?: { shared: true }): Promise<void>;
  /** Names this installation. A restore gives it another name. */
  installation(): string;
  /** Whether this account is still in the list. */
  isThere(account: string): boolean;
}

const MARK = '.installation';
const ACCOUNT = /^acc_/;

/**
 * The folders in which the browser keeps who is signed in where. They are in no backup, so what lies here can be of another
 * time than the accounts: it is put in order before the first page of an account opens (L36a, change 1340).
 */
export class Profiles {
  readonly #p: ProfilesParts;
  #work: Promise<void> | null = null;

  constructor(p: ProfilesParts) {
    this.#p = p;
  }

  /** Once in a process. When it fails no account is opened, and whoever asks next tries it again. */
  ready(): Promise<void> {
    this.#work ??= this.#putInOrder().catch((e: unknown) => {
      this.#work = null;
      throw e;
    });
    return this.#work;
  }

  async #putInOrder(): Promise<void> {
    const { folder } = this.#p;
    const now = this.#p.installation();
    const mark = join(folder, MARK);
    const before = await textOf(mark);
    for (const space of await foldersIn(folder)) {
      if (space.startsWith('.')) continue;
      const within = await foldersIn(join(folder, space));
      const accounts = within.filter((name) => ACCOUNT.test(name));
      // After a restore the rows are of another time than these sessions.
      if (before !== null && before !== now) {
        await this.#p.clear(space);
        continue;
      }
      // Before change 1340 the first account of a site shared the folder of its space.
      if (before === null) await this.#p.clear(space, { shared: true });
      for (const id of accounts) if (!this.#p.isThere(id)) await this.#p.clear(`${space}/${id}`);
    }
    if (before === now) return;
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(`${mark}.new`, now, { mode: 0o600 });
    await rename(`${mark}.new`, mark);
  }
}

const isMissing = (e: unknown): boolean => (e as { code?: unknown }).code === 'ENOENT';
async function textOf(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}
async function foldersIn(path: string): Promise<string[]> {
  try {
    const all = await readdir(path, { withFileTypes: true });
    return all.filter((x) => x.isDirectory()).map((x) => x.name);
  } catch (e) {
    if (isMissing(e)) return [];
    throw e;
  }
}
