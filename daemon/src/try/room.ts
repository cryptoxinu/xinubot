import { constants, existsSync } from 'node:fs';
import { copyFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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

/**
 * What has to be free before a copy is made: the database twice, as it is written anew once; the history of `home/` as one
 * file, unpacked and laid out; the files, where the volume writes them a second time; a new build; and the rest that stays.
 */
export async function neededFor(dir: DataDir, r: <T>(fn: (q: Reader) => T) => T, build = 0): Promise<number> {
  const all = 'SELECT ifnull(sum(size), 0) AS n FROM blobs WHERE refs > 0';
  const files = r((q) => Number(q.prepare(all).get()?.['n']));
  const isShared = files === 0 || (existsSync(dir.temp) && (await sharesBytes(dir.temp)));
  const home = sizeOf(join(dir.root, 'home'));
  return ROOM + 2 * snapshotSize(dir.database) + 3 * home + (isShared ? 0 : files) + BUILD_ROOM * build;
}
