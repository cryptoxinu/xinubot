import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DataDir } from '../store/datadir.ts';
import { DAY_MS } from './night.ts';

const LOG_DAYS = 7;
/** Files that are written all the time. Their writers take the old lines away, so only the last line counts. */
const WRITTEN = new Set(['daemon.log', 'egress.jsonl']);

/** Deletes every file in `logs/` that was begun more than seven days ago. */
export async function expireLogs(dir: DataDir, now: number): Promise<void> {
  const before = now - LOG_DAYS * DAY_MS;
  for (const entry of await readdir(join(dir.root, 'logs'), { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    const { birthtimeMs, mtimeMs } = await lstat(path);
    // A disk that keeps no time of birth says 0.
    const begun = WRITTEN.has(entry.name) || birthtimeMs <= 0 ? mtimeMs : Math.min(birthtimeMs, mtimeMs);
    if (begun < before) await rm(path, { force: true });
  }
}
