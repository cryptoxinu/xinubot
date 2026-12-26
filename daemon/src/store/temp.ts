import { lstatSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '../log.ts';
import { type DataDir, unlock } from './datadir.ts';

/**
 * Whatever this process and its programs put aside goes to `tmp/` of the data folder, SQLite's own files too: it takes
 * them away by itself, but not when it is killed in between. SQLite reads this once, so it comes before the first database.
 */
export function useOwnTemp(dir: DataDir): void {
  process.env['TMPDIR'] = dir.temp;
  process.env['SQLITE_TMPDIR'] = dir.temp;
}

/**
 * Empties `tmp/`, or takes from it only what nobody has touched since `before`. The caller holds the writer's lock, as
 * another daemon could be using these files. What cannot go is logged and tried again the next time.
 */
export async function emptyTemp(dir: DataDir, o: { log: Logger; before?: number }): Promise<void> {
  for (const name of readdirSync(dir.temp)) {
    const path = join(dir.temp, name);
    try {
      if (o.before !== undefined && lastTouch(path) >= o.before) continue;
      // A link is taken away as it is; what it leads to stays.
      if (lstatSync(path).isDirectory()) unlock(path);
      await rm(path, { recursive: true, force: true });
    } catch (e) {
      o.log.error('store.temp', e);
    }
  }
}

/** The newest change of the entry and of everything inside. A folder that nobody may look into counts as it is. */
function lastTouch(path: string): number {
  const s = lstatSync(path);
  const own = Math.max(s.mtimeMs, s.ctimeMs);
  if (!s.isDirectory()) return own;
  try {
    return Math.max(own, ...readdirSync(path).map((name) => lastTouch(join(path, name))));
  } catch {
    return own;
  }
}
