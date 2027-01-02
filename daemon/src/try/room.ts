import { constants, existsSync } from 'node:fs';
import { copyFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WorkerLink } from '../backup/worker-link.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { DataDir } from '../store/datadir.ts';
import { sizeOf } from '../update/folders.ts';
import { snapshotSize } from '../update/snapshot.ts';

const GB = 1024 ** 3;
/** Beside the copy itself this much stays free, or none is made. */
export const ROOM = 5 * GB;
/** With less than this a try-out goes, also one that is only being made: the real bots need it more. */
export const LEAST = 2 * GB;
/** Kept while one is there, and given up at once when the disk is full: the real bots write on while the copy goes. */
export const RESERVE = GB;
/** Of a build this lies there for a while: its image twice, and its app, which is not packed. */
const BUILD_ROOM = 6;

export const noRoom = (): XinuError =>
  new XinuError('conflict', 'there is not enough room on this Mac for a try-out', { reason: 'no_room' });

/** Whether two files can share their bytes on the volume of this folder. */
async function sharesBytes(folder: string): Promise<boolean> {
  const [one, two] = [join(folder, 'one.tmp'), join(folder, 'two.tmp')];
  try {
    await writeFile(one, 'x', { mode: 0o600 });
    await copyFile(one, two, constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    return false;
  } finally {
    for (const path of [one, two]) await rm(path, { force: true });
  }
}

/** The database twice, as it is written anew once; the history of `home/` as one file, unpacked and laid out. */
export const sizeToCopy = ({ root, database }: { root: string; database: string }): number =>
  2 * snapshotSize(database) + 3 * sizeOf(join(root, 'home'));

/**
 * What has to be free before a copy is made: what `sizeToCopy` says, the files, where the volume writes them a second
 * time, a new build, and the rest that stays. The folders can be large, so they are measured in a thread of its own.
 */
export async function neededFor(dir: DataDir, r: <T>(fn: (q: Reader) => T) => T, build = 0): Promise<number> {
  const all = 'SELECT ifnull(sum(size), 0) AS n FROM blobs WHERE refs > 0';
  const files = r((q) => Number(q.prepare(all).get()?.['n']));
  const isShared = files === 0 || (existsSync(dir.temp) && (await sharesBytes(dir.temp)));
  const worker = new WorkerLink();
  try {
    const copy = await worker.do('sizeForTry', { root: dir.root, database: dir.database });
    return ROOM + RESERVE + copy + (isShared ? 0 : files) + BUILD_ROOM * build;
  } finally {
    await worker.end();
  }
}
