import { AppleAway } from './apple.ts';
import type { Gh } from './github.ts';
import type { Keep, Replaceable } from './kept.ts';

/** All that this program touches, so that a test can put something else in its place. */
export interface Outside {
  gh: Gh;
  /** The repository to set up, as `owner/name`. */
  repository: string;
  keep: Keep;
  /** Keys of the models that came after the sitting. The large copy is never written again: nobody has another. */
  newer: Replaceable;
  say(line: string): void;
  /** What is typed is shown. */
  ask(question: string): Promise<string>;
  /** What is typed is not shown. */
  hidden(question: string): Promise<string>;
  /** Opens a page, or shows a file in Finder. */
  open(what: { page: string } | { file: string }): void;
  sleep(ms: number): Promise<void>;
  /** Keeps a file or folder out of the backups of this Mac. */
  leaveOut(path: string): void;
  downloads: string;
  /** For the keys that wait for their certificates; closed to others, and gone at the end. */
  folder: string;
  at: { apple: string; anthropic: string; openai: string };
}

const HOUR = 60 * 60_000;

/**
 * Waits until something is there that only a person may make. Undefined: it did not come in time. A connection that is
 * lost meanwhile, as when the lid is closed, is only one more look.
 */
export async function wait<T>(
  o: Outside,
  look: () => Promise<T | undefined>,
  { every = 10_000, most = HOUR } = {},
): Promise<T | undefined> {
  for (let waited = 0; waited <= most; waited += every) {
    const found = await look().catch((e: unknown) => {
      if (e instanceof AppleAway) return undefined;
      throw e;
    });
    if (found !== undefined) return found;
    await o.sleep(every);
  }
  return undefined;
}

export async function appears<T>(
  o: Outside,
  what: string,
  look: () => Promise<T | undefined>,
  every?: number,
): Promise<T> {
  const found = await wait(o, look, every === undefined ? {} : { every });
  if (found === undefined)
    throw new Error(`${what} did not appear within an hour. Start again: what is done stays done`);
  return found;
}
