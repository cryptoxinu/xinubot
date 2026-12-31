import { GUARDED_PATHS } from '../../policy/hard-blocks.data.ts';
import type { Entry, SkipReason } from './types.ts';

export const LIMITS = {
  files: 2_000,
  levels: 8,
  file: 1_000_000,
  total: 50_000_000,
  /** So many entries are listed beside those that are read. What lies in a folder after that is listed with it. */
  listed: 5_000,
  /**
   * Of old conversations (R-518): one file, all of them together, and how many there may be. Some programs write all that
   * was ever said into one file.
   */
  chatFile: 100_000_000,
  chats: 200_000_000,
  /** So much of them is opened to say how many had no room. A file after that counts as one. */
  chatsCounted: 1_000_000_000,
  /** Beyond the room for them only a file of this size is opened to be counted. A larger one counts as one, too. */
  chatFileCounted: 5_000_000,
  chatCount: 50_000,
} as const;

/** Where old conversations lie as text. */
export const CHATS =
  /^(?:.*\/)?(?:(?:sessions|conversations|chats|history|transcripts)\/.*\.(?:jsonl?|md)|conversations(?:-\d{1,4})?\.jsonl?)$/i;
const isChat = (path: string): boolean =>
  CHATS.test(path) && !/(?:^|\/)(?:skills|memory|memories|notes)\//i.test(path);
/** The most that is read of a file. */
export const mostOf = (path: string): number => (isChat(path) ? LIMITS.chatFile : LIMITS.file);

/** Names that say that a file holds a key, a sign-in or a token. Such a file is never opened, whatever is in it. */
const CLOSED =
  /^(?:\.env.*|\.?auth.*|.*token.*|.*secret.*|.*credential.*|.*cookie.*|.*\.(?:key|pem|p12|pfx|keychain(?:-db)?|kdbx))$/i;
/** The parts of a browser's profile. */
const BROWSER =
  /^(?:user[ -]data|browser|browser[ -]profiles?|\.?playwright.*|puppeteer.*|chrom(?:e|ium).*)$/i;
/** Folders of programs and of what they can make again. */
const MACHINE =
  /^(?:node_modules|\.git|\.hg|\.svn|\.?venv|__pycache__|\.?caches?|\.?logs?|dist|build|target|\.build|\.next|__macosx|\.trash)$/i;
const DATABASE = /\.(?:db|sqlite3?|sqlite|mdb|realm|lance)(?:-(?:wal|shm|journal))?$/i;
const LOG = /\.(?:log|out|err)(?:\.\d+)?$/i;
const ARCHIVE = /\.(?:zip|tar|t?gz|bz2|xz|7z|rar)$/i;

export const lower = (path: string): string => path.normalize('NFC').toLowerCase();

/** Why nobody opens what has this path, from its name alone. */
export function closedBy(path: string, isFolder: boolean): { fault: SkipReason; note?: string } | null {
  const whole = `/${lower(path).replace(/\/$/, '')}/`;
  const parts = whole.slice(1, -1).split('/');
  // A task may be called "browser" or "build".
  const isTask = (n: number): boolean => parts[n - 1] === 'skills';
  if (parts.some((p, n) => CLOSED.test(p) || (BROWSER.test(p) && !isTask(n))) || isGuarded(whole))
    return { fault: 'sensitive_path' };
  const name = parts.at(-1) ?? '';
  if (isFolder)
    return MACHINE.test(name) && !isTask(parts.length - 1)
      ? { fault: 'not_converted', note: MADE_AGAIN }
      : null;
  if (DATABASE.test(name)) return { fault: 'unsupported_format', note: A_DATABASE };
  if (LOG.test(name)) return { fault: 'unsupported_format', note: 'a log' };
  if (ARCHIVE.test(name)) return { fault: 'unsupported_format', note: 'an archive inside of it' };
  return null;
}
const isGuarded = (whole: string): boolean =>
  (GUARDED_PATHS['sensitive_path'] ?? []).some((p) => whole.includes(`/${p}/`));
const MADE_AGAIN = 'a folder of programs or of what they make again';
/** What a database holds is only its own program's to read (R-518). */
export const A_DATABASE =
  'a database is never opened; conversations that the old assistant exports as text can be brought over';

/** Counts what is taken in, and says what goes beyond. */
export class Room {
  #files = 0;
  #bytes = 0;
  #listed = 0;
  #chats = 0;

  /** The entry as it goes on the list. `at`: when it was last written. */
  put(path: string, size: number, fault?: { fault: SkipReason; note?: string }, at?: number): Entry {
    // Conversations have room of their own. Whoever reads them leaves out the oldest, and not the last on the list.
    const chat = isChat(path);
    if (!chat) this.#listed++;
    const why = fault ?? (chat ? this.#beyondChats(size) : this.#beyond(size));
    if (why === null && !chat) {
      this.#files++;
      this.#bytes += size;
    }
    return {
      ...{ path, size, notes: why?.note === undefined ? [] : [why.note] },
      ...(why === null ? {} : { fault: why.fault }),
      ...(at === undefined ? {} : { at }),
    };
  }
  /** Whether a folder is still looked into. */
  get hasRoom(): boolean {
    return this.#listed < LIMITS.listed;
  }
  #beyondChats(size: number): { fault: SkipReason; note?: string } | null {
    if (size > LIMITS.chatFile) return { fault: 'too_large' };
    return ++this.#chats > LIMITS.chatCount ? { fault: 'over_limit' } : null;
  }
  #beyond(size: number): { fault: SkipReason; note?: string } | null {
    if (size > LIMITS.file) return { fault: 'too_large' };
    if (this.#files >= LIMITS.files || this.#bytes + size > LIMITS.total) return { fault: 'over_limit' };
    return null;
  }
}
