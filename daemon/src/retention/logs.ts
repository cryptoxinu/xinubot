import { lstat, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { type DataDir, filesBelow } from '../store/datadir.ts';

/** Files that are written all the time. Their writers take the old lines away, so only the last line counts. */
const WRITTEN = new Set(['daemon.log', 'egress.jsonl']);

/** Deletes every file in `logs/` that was begun before that. A link goes as it is, and nothing that it leads to. */
export async function expireLogs(dir: DataDir, before: number): Promise<void> {
  for (const { path } of filesBelow(join(dir.root, 'logs'))) {
    const { birthtimeMs, mtimeMs } = await lstat(path);
    // A disk that keeps no time of birth says 0.
    const begun = WRITTEN.has(basename(path)) || birthtimeMs <= 0 ? mtimeMs : Math.min(birthtimeMs, mtimeMs);
    if (begun < before) await rm(path, { force: true });
  }
}
