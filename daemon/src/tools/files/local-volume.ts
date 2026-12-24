import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { StoreAccess } from '../../policy/facts.ts';
import { isIn } from '../paths/guard.ts';
import { folded } from '../paths/sensitive.ts';

/** Whether a real path lies on a disk of this Mac. It may not exist yet. */
export type IsLocal = (real: string) => Promise<boolean>;

/** Folders that a program copies to a service, where others can have been given access to them. */
const COPIED = ['/library/cloudstorage/', '/library/mobile documents/'];
/** They are found at any place, and with more after the name, as `OneDrive - Example`. */
const COPIED_NAME = /^(?:dropbox|google ?drive|onedrive)/;

export function isCopiedAway(real: string): boolean {
  const path = `${folded(real)}/`;
  return COPIED.some((part) => path.includes(part)) || path.split('/').some((p) => COPIED_NAME.test(p));
}

/** Who can read a file in a folder of the owner. Nobody can be asked about a copy elsewhere, so that is unknown (R-269). */
export async function fileAccess(real: string, ref: string, isLocal: IsLocal): Promise<StoreAccess> {
  if (isCopiedAway(real)) return { ref, access: 'unknown', version: 'copied' };
  return (await isLocal(real))
    ? { ref, access: 'only_owner', version: 'local' }
    : { ref, access: 'unknown', version: 'elsewhere' };
}

/** The kinds of a disk. A program can offer files of its own as a volume and call it local, so its word is not enough. */
const DISKS = new Set(['apfs', 'hfs', 'exfat', 'msdos', 'ntfs']);
/** Where macOS keeps what it shows under `/`, such as the home folders. */
const DATA_VOLUME = '/System/Volumes/Data';
const PROGRAM = '/sbin/mount';
const TIMEOUT_MS = 3_000;

const listVolumes = (): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(PROGRAM, { env: {}, timeout: TIMEOUT_MS }, (e, out) =>
      e === null ? resolve(out) : reject(new Error('mount', { cause: e })),
    );
  });
const deviceOf = async (path: string): Promise<number> => (await stat(path)).dev;

/** Reads the list of volumes. `o` is for tests, which mount nothing. */
export const macVolumes =
  (o = { list: listVolumes, deviceOf }): IsLocal =>
  async (real) => {
    const volumes = (await o.list()).split('\n').flatMap((line) => {
      const [, at, kind, rest = ''] = /^.+ on (\/.*) \(([^,()]+)((?:, [^()]*)?)\)$/.exec(line) ?? [];
      return at === undefined || kind === undefined
        ? []
        : [{ at, kind, isLocal: /, local(?:,|$)/.test(rest) }];
    });
    const device = await o.deviceOf(await nearest(real, o.deviceOf));
    // The innermost first. Only the one that has the same device is asked for, as a server that is gone never answers.
    const inside = [real, `${DATA_VOLUME}${real}`].flatMap((path) =>
      volumes
        .filter((v) => isIn(path, v.at))
        .toSorted((a, b) => b.at.length - a.at.length)
        .slice(0, 1),
    );
    for (const v of inside) if ((await o.deviceOf(v.at)) === device) return v.isLocal && DISKS.has(v.kind);
    return false;
  };

/** The folder nearest to it that is there. */
async function nearest(real: string, look: (path: string) => Promise<number>): Promise<string> {
  for (let at = real; at !== '/'; at = dirname(at)) {
    try {
      await look(at);
      return at;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  return '/';
}
