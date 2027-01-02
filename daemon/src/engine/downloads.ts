import { randomUUID } from 'node:crypto';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { XinuError } from '../errors.ts';

const MB = 1024 ** 2;
/** What one file and one run may bring in, wherever it comes from (L17, rule 27; L60, rule 32). */
export const MOST_OF_A_FILE = 100 * MB;
export const MOST_OF_A_RUN = 500 * MB;
/** The end of the name of a file that has not been checked yet. */
const UNFINISHED = '.part';

export const tooLarge = (): XinuError =>
  new XinuError('unsupported', 'the file is larger than 100 MB, or this task has taken 500 MB already', {
    notYet: 'size',
  });

/** Whether this is the name of a file from a bot's own Mac. It never goes on without the labels of that Mac. */
export const isOfMac = (name: string): boolean => /^run_[0-9A-Z]{26}-mac-/.test(name);
/** The same from the account for work in there (L60c). Its labels are those of its project, and often nothing is private. */
export const isOfWork = (name: string): boolean => /^run_[0-9A-Z]{26}-work-/.test(name);

/** What one run has brought in, and what is kept free for files on their way. */
interface Share {
  used: number;
  reserved: number;
  waiting: (() => void)[];
}

/**
 * The quarantine, as far as files for a run go: one allowance for each run, which a page and the bot's own Mac ask alike. The
 * size of a file is known only once it is there, so before the first byte as much is kept free as it may have at most.
 */
export class Downloads {
  readonly #folder: string;
  readonly #shares = new Map<string, Promise<Share>>();
  #begun: Promise<void> | null = null;

  /** `folder`: the quarantine. */
  constructor(folder: string) {
    this.#folder = folder;
  }

  /** Clears away what an earlier process has not finished, once and before the first file. It counts for nobody. */
  begin(): Promise<void> {
    return (this.#begun ??= this.#clear());
  }
  async #clear(): Promise<void> {
    for (const name of await this.#names())
      if (name.endsWith(UNFINISHED)) await rm(join(this.#folder, name), { force: true });
  }

  /**
   * One file for this run. `bring` gets the most that it may have, and gives what lies in the quarantine then. When only
   * files on their way stand in between, it waits for them: which of two comes first changes nothing for either.
   */
  async take<T extends { size: number }>(runId: string, bring: (most: number) => Promise<T>): Promise<T> {
    const share = await this.#shareOf(runId);
    const most = await reserve(share);
    let size = 0;
    try {
      const got = await bring(most);
      size = got.size;
      return got;
    } finally {
      share.reserved -= most;
      share.used += size;
      for (const go of share.waiting.splice(0)) go();
    }
  }

  /** Two names for a new file: one until it has been checked, and the one that counts. `mac`, `work`: it comes from the bot's own Mac. */
  place(runId: string, from: 'web' | 'mac' | 'work' = 'web'): { unfinished: string; path: string } {
    const path = join(this.#folder, `${runId}-${from === 'web' ? '' : `${from}-`}${randomUUID()}`);
    return { unfinished: `${path}${UNFINISHED}`, path };
  }

  /** The run has ended. What it took is counted anew from the disk should it go on after all. */
  forget(runId: string): void {
    void this.#shares.get(runId)?.then((share) => {
      if (share.reserved === 0) this.#shares.delete(runId);
    });
  }

  #shareOf(runId: string): Promise<Share> {
    const known = this.#shares.get(runId);
    if (known !== undefined) return known;
    const counted = this.#count(runId).then((used) => ({ used, reserved: 0, waiting: [] }));
    this.#shares.set(runId, counted);
    return counted;
  }
  /** After a start only the disk knows what it was. */
  async #count(runId: string): Promise<number> {
    // Whether that went well is told by the module. What is unfinished is not counted in any case.
    await this.begin().catch(() => undefined);
    const names = await this.#names();
    const own = names.filter((n) => n.startsWith(`${runId}-`) && !n.endsWith(UNFINISHED));
    const sizes = await Promise.all(
      own.map((n) =>
        stat(join(this.#folder, n)).then(
          (s) => s.size,
          () => 0,
        ),
      ),
    );
    return sizes.reduce((a, b) => a + b, 0);
  }
  /** Before the first file there is no folder. */
  #names(): Promise<string[]> {
    return readdir(this.#folder).catch(() => []);
  }
}

async function reserve(share: Share): Promise<number> {
  for (;;) {
    const most = Math.min(MOST_OF_A_FILE, MOST_OF_A_RUN - share.used);
    if (most <= 0) throw tooLarge();
    if (share.used + share.reserved + most <= MOST_OF_A_RUN) {
      share.reserved += most;
      return most;
    }
    await new Promise<void>((go) => void share.waiting.push(go));
  }
}
