import { execFile } from 'node:child_process';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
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

const DOWNLOADS = /^\/users\/[^/]+\/downloads(?:\/|$)/;
/** Whether it lies in somebody's folder for downloads. */
export const isDownload = (path: string): boolean => DOWNLOADS.test(`${folded(path)}/`);
/** Whether somebody's folder for downloads can lie in it. */
const holdsDownloads = (path: string): boolean =>
  isDownload(path) || /^\/(?:users(?:\/[^/]+)?)?$/.test(folded(path));

const placeOf = (path: string): string => sha256(Buffer.from(folded(path)));

/**
 * Which files in the folders of the owner hold text from outside (R-535): what macOS marked, what lies in Downloads, and
 * what a bot saved there out of the web, a mail or an attachment. It is known by its place or by its bytes.
 */
export class OutsideFiles {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #quarantined: Quarantined;

  constructor(o: { store: () => Store; clock: Clock; quarantined: Quarantined }) {
    this.#store = o.store;
    this.#clock = o.clock;
    this.#quarantined = o.quarantined;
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

  /** The same for all that lies in one opened folder, for a command that can read any of it. */
  async anyIn(folder: { path: string; ids: readonly string[] }): Promise<boolean> {
    if (holdsDownloads(folder.path)) return true;
    const row = this.#store().readTx((r) =>
      r
        .prepare(
          'SELECT 1 AS n FROM outside_files WHERE folder_id IN (SELECT value FROM json_each(?)) LIMIT 1',
        )
        .get([JSON.stringify(folder.ids)]),
    );
    return row !== undefined || (await this.#quarantined([folder.path], true));
  }

  /** Before the bytes stand there, so that a kill in between leaves nothing that passes for the owner's own. */
  note(files: readonly { path: string; folderId: string; sha256: string }[]): void {
    if (files.length === 0) return;
    this.#store().tx((t) => {
      for (const f of files) this.#add(t, f);
    });
  }
  #add(t: Tx, f: { path: string; folderId: string; sha256: string }): void {
    t.prepare(
      'INSERT OR IGNORE INTO outside_files (place, folder_id, sha256, created_at) VALUES (?, ?, ?, ?)',
    ).run([...[placeOf(f.path), f.folderId, f.sha256, this.#clock.now()]]);
  }

  /** What a bot moves within the folders stays what it is at its new place. */
  moved(files: readonly { from: string; to: string; folderId: string }[]): void {
    this.#store().tx((t) => {
      const known = t.prepare('SELECT sha256 FROM outside_files WHERE place = ?');
      for (const { from, to, folderId } of files)
        for (const row of known.all([placeOf(from)]))
          this.#add(t, { path: to, folderId, sha256: String(row['sha256']) });
    });
  }
}
