import { closeSync, constants, lstatSync, openSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { XinuError } from '../../errors.ts';
import { decoded } from '../../web/fetch/decode.ts';
import { fromHost, onHost, type FileHost } from '../../tools/files/host-folder.ts';
import { readWhole, sha256 } from '../../tools/files/hash.ts';
import type { Folders } from '../../tools/paths/folders.ts';
import { FileGuard, isIn } from '../../tools/paths/guard.ts';
import { pathError } from '../../tools/paths/open.ts';
import { isSensitive } from '../../tools/paths/sensitive.ts';

export interface InFolder {
  folderId: string;
  relPath: string;
}
/** What stands at a place: of a folder what lies in it directly, of a file that one alone. */
export interface Looked {
  hosted?: boolean;
  truncated?: boolean;
  real: string;
  /** The folder in which it can be seen that something has changed. */
  folder: string;
  isFolder: boolean;
  /** By name, with what tells one state of it from the next. */
  entries: Record<string, string>;
}

declare module '../../host.ts' {
  interface PortMap {
    /** The folders of the owner for work that has no run (L41a). */
    ownPlaces: Pick<OwnPlaces, 'look' | 'bytes'>;
  }
}
type Opened = Pick<Folders, 'list' | 'layers' | 'isAway' | 'refresh'>;

const MOST_ENTRIES = 5000;
const MOST_BYTES = 2_000_000;
/** What programs lay down for a moment, and what nobody sees in a folder. */
const PASSING = /^(?:\.|~\$)|\.(?:crdownload|part|partial|download|tmp)$/i;

/**
 * The places in the folders of the owner that something may be started by. It has no run, so a folder counts for the
 * space, by the same guard that the file tools have: links are followed first, and what is sensitive is never looked at.
 */
export class OwnPlaces {
  readonly #folders: () => Opened | null;
  readonly #host: FileHost;
  readonly #guard: FileGuard;

  constructor(o: { folders: () => Opened | null; host: FileHost; dataRoot: string }) {
    this.#folders = o.folders;
    this.#host = o.host;
    this.#guard = new FileGuard({
      ...{
        dataRoot: o.dataRoot,
        layers: (space) => o.folders()?.layers(space) ?? [],
        spaceOf: (space) => space,
      },
    });
  }

  async refresh(): Promise<void> {
    await this.#folders()?.refresh?.();
  }

  /** The real path. Throws for one that may not be watched now. The last part of it may still be missing. */
  real(space: string, { folderId, relPath }: InFolder): string {
    const field = { field: 'trigger.path' };
    const folders = this.#folders();
    if (folders === null) throw new XinuError('unsupported', 'the tools for files are off');
    const folder = folders.list(space).find((f) => f.id === folderId);
    if (folder === undefined) {
      if (folders.isAway(folderId))
        throw new XinuError('not_found', 'the folder is not there now', {
          reason: 'offline',
          host: folderId.startsWith('fld_H'),
        });
      throw new XinuError('not_found', 'this folder is not open in this space', field);
    }
    if (folder.hostChoice) {
      const input = join(folder.path, relPath);
      const at = this.#guard.chosen(input, space);
      if (at?.folderId !== folderId || at.relPath !== relPath)
        throw new XinuError('permission_missing', 'Choose a file inside the shared folder.');
      return at.real;
    }
    const { real, zone } = this.#guard.resolve(join(folder.path, relPath), space);
    if (zone === 'sensitive' || zone === 'guarded')
      throw new XinuError('policy_blocked', 'nothing is ever started by a place like this', field);
    if (!isIn(real, folder.path))
      throw new XinuError('policy_blocked', 'this leads out of the folder that you opened', field);
    try {
      closeSync(openSync(isThere(real) ? real : dirname(real), constants.O_RDONLY | constants.O_NONBLOCK));
    } catch (e) {
      throw pathError(e, relPath === '' ? folder.label : relPath);
    }
    return real;
  }

  async look(space: string, path: InFolder): Promise<Looked> {
    const real = this.real(space, path);
    const selected = this.#guard.chosen(real, space);
    if (selected?.hostChoice) {
      const place = { folderId: selected.hostChoice, relPath: path.relPath };
      const stat = await this.#host()
        .call('files.stat', { place })
        .catch((error: unknown) => {
          if (error instanceof XinuError && error.code === 'not_found' && path.relPath) return null;
          throw error;
        });
      if (stat?.kind !== 'folder')
        return {
          hosted: true,
          real,
          folder: dirname(real),
          isFolder: false,
          entries: stat ? { [basename(real)]: String(stat.size) + ':' + String(stat.modifiedAt) } : {},
        };
      const entries: Record<string, string> = Object.create(null) as Record<string, string>;
      const allowed = (name: string) =>
        !PASSING.test(basename(name)) &&
        !isSensitive(name) &&
        this.#guard.chosen(name, space)?.folderId === path.folderId;
      let truncated = false;
      for await (const e of onHost(
        this.#host,
        real,
        place,
        1,
        allowed,
        () => {
          truncated = true;
        },
        MOST_ENTRIES,
      )) {
        entries[e.path] = e.kind === 'folder' ? 'folder' : String(e.size) + ':' + String(e.modifiedAt);
      }
      return { hosted: true, real, folder: real, isFolder: true, entries, truncated };
    }
    const own = statSync(real, { throwIfNoEntry: false });
    if (own?.isDirectory() !== true) {
      const entries = own === undefined ? {} : { [basename(real)]: markOf(real) ?? '' };
      return { real, folder: dirname(real), isFolder: false, entries };
    }
    // Of a folder that is closed to this space not even the name is told.
    const closed = new Set(
      this.#folders()
        ?.layers(space)
        .flatMap((l) => (l.folder === null ? [l.path] : [])),
    );
    const names = readdirSync(real).filter(
      (n) => !PASSING.test(n) && !isSensitive(join(real, n)) && !closed.has(join(real, n)),
    );
    const marks = names
      .sort()
      .slice(0, MOST_ENTRIES)
      .flatMap((n) => {
        const child = join(real, n);
        const mark = markOf(child);
        return mark === null ? [] : [[n, mark] as const];
      });
    return {
      real,
      folder: real,
      isFolder: true,
      entries: Object.fromEntries(marks),
      ...(names.length > MOST_ENTRIES ? { truncated: true } : {}),
    };
  }

  /** The owner may have changed it after the bot did. Keep the original reader for this check. */
  async stillAs(space: string, path: string, digest: string | null, hosted: boolean): Promise<boolean> {
    if (digest === null) return true;
    try {
      const at = this.#guard.chosen(path, space);
      if (at?.hostChoice)
        return (
          (await fromHost(this.#host, { folderId: at.hostChoice, relPath: at.relPath ?? '' })).sha256 ===
          digest
        );
      if (hosted) return true;
      return sha256((await readWhole(path)).data) === digest;
    } catch {
      return true;
    }
  }

  async read(space: string, path: InFolder): Promise<{ text: string; name: string }> {
    const { data, real } = await this.#whole(space, path, MOST_BYTES);
    if (data.includes(0))
      throw new XinuError('unsupported', 'this file is no text', { reason: 'page_unread' });
    return { text: decoded(data), name: basename(real) };
  }
  /** The file as it lies there. One of more than `most` bytes is refused as `invalid_argument`. */
  async bytes(space: string, path: InFolder, most: number): Promise<Buffer> {
    return (await this.#whole(space, path, most)).data;
  }
  async #whole(space: string, path: InFolder, most: number): Promise<{ data: Buffer; real: string }> {
    await this.refresh();
    const real = this.real(space, path);
    const selected = this.#guard.chosen(real, space);
    const { data } = selected?.hostChoice
      ? await fromHost(this.#host, { folderId: selected.hostChoice, relPath: path.relPath }, most)
      : await readWhole(real, most);
    return { data, real };
  }
}

const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
/** Of a folder in a folder only that it is there: what lies in it is no child of the one that is watched. */
function markOf(path: string): string | null {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (s === undefined) return null;
  return s.isDirectory() ? 'folder' : `${s.size}:${Math.trunc(s.mtimeMs)}:${s.ino}`;
}
