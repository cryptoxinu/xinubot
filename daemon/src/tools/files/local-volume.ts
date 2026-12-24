import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isIn } from '../paths/guard.ts';

/** The kind of the disk of this Mac that a real path lies on, and null for any other volume. It may not exist yet. */
export type DiskOf = (real: string) => Promise<string | null>;

/** The kinds of a disk. A program can offer files of its own as a volume and call it local, so its word is not enough. */
const DISKS = new Set(['apfs', 'hfs', 'exfat', 'msdos', 'ntfs']);
/** On these every file is shown as one that can be started, so that it says nothing. */
export const WITHOUT_MODES: ReadonlySet<string> = new Set(['exfat', 'msdos']);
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

export interface VolumeReader {
  /** What `mount` prints. */
  list: () => Promise<string>;
  deviceOf: (path: string) => Promise<number>;
}
/** Reads the list of volumes. `o` is for tests, which mount nothing. */
export const macVolumes =
  (o: VolumeReader = { list: listVolumes, deviceOf }): DiskOf =>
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
    for (const v of inside)
      if ((await o.deviceOf(v.at)) === device) return v.isLocal && DISKS.has(v.kind) ? v.kind : null;
    return null;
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
