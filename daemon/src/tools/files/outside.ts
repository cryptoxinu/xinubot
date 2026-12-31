import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { PROTECTION } from '../../protection/open.ts';
import type { Store } from '../../store/index.ts';
import { folded } from '../paths/sensitive.ts';
import { sha256 } from './hash.ts';

/** Whether macOS marked any of these as brought from outside: them alone, or all that lies in them with `whole`. */
export type Quarantined = (paths: readonly string[], whole: boolean) => Promise<boolean>;

const FIND = '/usr/bin/find';
const MOST_MS = 3_000;
/** So many paths go to one call: a command line has a greatest length. */
const BATCH = 200;

/** What browsers, mail and messengers leave on a file that they saved. When nobody can say it, it came from outside. */
export const macQuarantine: Quarantined = async (paths, whole) => {
  for (let at = 0; at < paths.length; at += BATCH)
    if (await isMarked(paths.slice(at, at + BATCH), whole)) return true;
  return false;
};
const isMarked = (paths: readonly string[], whole: boolean): Promise<boolean> =>
  new Promise((resolve) => {
    const depth = whole ? [] : ['-maxdepth', '0'];
    // The paths are absolute, so none can be an option.
    const args = [...paths, ...depth, '-xattrname', 'com.apple.quarantine', '-print', '-quit'];
    execFile(FIND, args, { env: {}, timeout: MOST_MS }, (e, out) => resolve(e !== null || out !== ''));
  });

/**
 * Puts the mark of macOS on files from outside, so that the system looks at a program before it is opened. `text`: one that
 * stood on a file before, with what the owner has said of it.
 */
export type MarkOutside = (paths: readonly string[], text?: string) => Promise<void>;
/** The mark that a file bears, as it stands there, and null for none. */
export type MarkOf = (path: string) => Promise<string | null>;

const XATTR = '/usr/bin/xattr';
const MARK = 'com.apple.quarantine';
/** The form in which browsers write it: brought from outside, and nobody has said yes to it yet. */
const markText = (now: number): string => `0081;${Math.floor(now / 1000).toString(16)};Xinu Bot;`;
export const macMark =
  (clock: Pick<Clock, 'now'>): MarkOutside =>
  async (paths, text = markText(clock.now())) => {
    if (process.platform !== 'darwin') return;
    for (let at = 0; at < paths.length; at += BATCH)
      await new Promise<void>((resolve, reject) => {
        const args = ['-w', '-s', MARK, text, ...paths.slice(at, at + BATCH)];
        execFile(XATTR, args, { env: {}, timeout: MOST_MS }, (e) => {
          if (e === null) resolve();
          else
            reject(
              new XinuError('tool_failed', 'macOS did not take the mark of a file from outside', {
                cause: e.message,
              }),
            );
        });
      });
  };

/** It ends with 1 for a file without a mark, and in another way when nobody could look. */
export const macMarkOf: MarkOf = (path) =>
  process.platform === 'darwin'
    ? new Promise((resolve, reject) => {
        execFile(XATTR, ['-p', '-s', MARK, path], { env: {}, timeout: MOST_MS }, (e, out) => {
          if (e === null) resolve(out.trim());
          else if (e.code === 1) resolve(null);
          else
            reject(
              new XinuError('tool_failed', 'the mark of a file could not be read', { cause: e.message }),
            );
        });
      })
    : Promise.resolve(null);

const DOWNLOADS = /^\/users\/[^/]+\/downloads(?:\/|$)/;
/** Whether it lies in somebody's folder for downloads. */
export const isDownload = (path: string): boolean => DOWNLOADS.test(`${folded(path)}/`);
/** Whether somebody's folder for downloads can lie in it. */
const holdsDownloads = (path: string): boolean =>
  isDownload(path) || /^\/(?:users(?:\/[^/]+)?)?$/.test(folded(path));

const placeOf = (path: string): string => sha256(Buffer.from(folded(path)));
/** The digests of all the folders that a file lies in. */
function foldersOf(path: string): string[] {
  const up = dirname(path);
  return up === path ? [] : [placeOf(up), ...foldersOf(up)];
}
/** A file that came from outside, at its place in a folder of the owner. */
export interface Brought {
  path: string;
  folderId: string;
  sha256: string;
}

/**
 * Which files in the folders of the owner hold text from outside (R-535): what macOS marked, what lies in Downloads, and
 * what a bot saved there out of the web, a mail or an attachment. It is known by its place or by its bytes.
 */
export class OutsideFiles {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #quarantined: Quarantined;
  readonly #mark: MarkOutside;
  readonly #markOf: MarkOf;
  readonly #log: Pick<Logger, 'error'> | undefined;

  constructor(o: {
    store: () => Store;
    clock: Clock;
    quarantined: Quarantined;
    mark?: MarkOutside;
    markOf?: MarkOf;
    log?: Pick<Logger, 'error'>;
  }) {
    this.#store = o.store;
    this.#clock = o.clock;
    this.#quarantined = o.quarantined;
    this.#mark = o.mark ?? macMark(o.clock);
    this.#markOf = o.markOf ?? macMarkOf;
    this.#log = o.log;
  }

  /** Whether any of these files came from outside. `digests`: of what was read of them. */
  async anyOf(paths: readonly string[], digests: readonly string[] = []): Promise<boolean> {
    if (paths.length === 0) return false;
    if (paths.some(isDownload)) return true;
    const row = this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT 1 AS n FROM outside_files WHERE place IN (SELECT value FROM json_each(?1))
             OR sha256 IN (SELECT value FROM json_each(?2)) LIMIT 1`,
        )
        .get([JSON.stringify(paths.map(placeOf)), JSON.stringify(digests)]),
    );
    return row !== undefined || (await this.#quarantined(paths, false));
  }

  /**
   * The same for all that lies in one opened folder, for a command that can read any of it. By its path as well: a folder
   * that was closed and opened again has another id.
   */
  async anyIn(folder: { path: string; ids: readonly string[] }): Promise<boolean> {
    if (holdsDownloads(folder.path)) return true;
    const row = this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT 1 AS n FROM outside_files WHERE folder_id IN (SELECT value FROM json_each(?1))
             OR EXISTS (SELECT 1 FROM json_each(within) WHERE value = ?2) LIMIT 1`,
        )
        .get([JSON.stringify(folder.ids), placeOf(folder.path)]),
    );
    return row !== undefined || (await this.#quarantined([folder.path], true));
  }

  /**
   * Before they leave the workspace, so that they never stand in a folder of the owner without it. On a disk that keeps no
   * marks the file goes where the owner wants it all the same.
   */
  async mark(paths: readonly string[], copied: ReadonlyMap<string, string> = new Map()): Promise<void> {
    if (paths.length === 0 || !PROTECTION.open) return;
    const fresh: string[] = [];
    for (const path of paths) {
      // Only a mark recorded on the original copy of these bytes can speak for the owner.
      const expected = copied.get(path);
      if (expected !== undefined) {
        try {
          const text = await this.#markOf(path);
          if (text && sha256(Buffer.from(text)) === expected) continue;
        } catch (e) {
          this.#log?.error('files.unmarked', e, { count: 1 });
        }
      }
      fresh.push(path);
    }
    if (fresh.length === 0) return;
    try {
      await this.#mark(fresh);
    } catch (e) {
      this.#log?.error('files.unmarked', e, { count: fresh.length });
    }
  }

  /** A replacement takes the mark of the file it replaces before it stands in its place. */
  async carry(from: string, to: string): Promise<void> {
    await this.copyMark(from, to);
  }

  /** Only the digest is kept, and only if the copy really received that mark. */
  async copyMark(from: string, to: string): Promise<string | undefined> {
    if (!PROTECTION.open) return;
    try {
      const text = await this.#markOf(from);
      if (!text) return;
      await this.#mark([to], text);
      return sha256(Buffer.from(text));
    } catch (e) {
      this.#log?.error('files.unmarked', e, { count: 1 });
      return;
    }
  }

  /** Before the bytes stand there, so that a kill in between leaves nothing that passes for the owner's own. */
  note(files: readonly Brought[]): void {
    if (files.length === 0) return;
    const now = this.#clock.now();
    this.#store().tx((t) => {
      const add = t.prepare(
        'INSERT OR IGNORE INTO outside_files (place, folder_id, within, sha256, created_at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const { path, folderId, sha256 } of files)
        add.run([placeOf(path), folderId, JSON.stringify(foldersOf(path)), sha256, now]);
    });
  }

  /**
   * What a bot moves within the folders stays what it is at its new place, also when only its place said so. What macOS
   * marked, or what is known by its bytes, takes that along by itself.
   */
  async moved(
    files: readonly { from: string; to: string; folderId: string }[],
    digest: (path: string) => Promise<string>,
  ): Promise<void> {
    const known = this.#store().readTx((r) => {
      const at = r.prepare('SELECT 1 AS n FROM outside_files WHERE place = ?');
      return files.filter(({ from }) => isDownload(from) || at.get([placeOf(from)]) !== undefined);
    });
    const found: Brought[] = [];
    for (const { from, to, folderId } of known)
      found.push({ path: to, folderId, sha256: await digest(from) });
    this.note(found);
  }
}
