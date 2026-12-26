import { lstat, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Logger } from '../log.ts';
import { type DataDir, filesBelow, isAway } from '../store/datadir.ts';

/** Files that are written all the time. Their writers take the old lines away, so only the last line counts. */
const WRITTEN = new Set(['daemon.log', 'egress.jsonl', 'up.jsonl']);

/**
 * Deletes every file in `logs/` that was begun before that. A link goes as it is, and nothing that it leads to. What
 * cannot go is logged and tried again the next night.
 */
export async function expireLogs(dir: DataDir, o: { log: Logger; before: number }): Promise<void> {
  const cannot = (_: string, e: unknown): void => o.log.error('retention.logs', e);
  for (const { path } of filesBelow(join(dir.root, 'logs'), { cannot }))
    try {
      const { birthtimeMs, mtimeMs } = await lstat(path);
      // A disk that keeps no time of birth says 0.
      const begun =
        WRITTEN.has(basename(path)) || birthtimeMs <= 0 ? mtimeMs : Math.min(birthtimeMs, mtimeMs);
      if (begun < o.before) await rm(path, { force: true });
    } catch (e) {
      if (!isAway(e)) cannot(path, e);
    }
}
