import { XinuError } from '../errors.ts';
import type { DataDir } from './datadir.ts';
import { touchPrivate } from './datadir.ts';
import { openDatabase } from './driver-node-sqlite.ts';

/**
 * The brief gives a second one second to be refused. SQLite waits in many short sleeps, and a busy Mac makes each longer:
 * 500 took 1,018 there.
 */
const WAIT_MS = 200;

/**
 * Makes this process the only writer until it ends or lets go. The lock is a transaction held open on an empty SQLite
 * file, so it vanishes with the process and a crash never leaves one behind.
 */
export function takeWriterLock(dir: DataDir): { release(): void } {
  touchPrivate(dir.lock);
  const db = openDatabase(dir.lock, { waitMs: WAIT_MS });
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (e) {
    db.close();
    // Xinu Host reads the reason and waits for the other one, as for a port that is taken.
    if (e instanceof XinuError && e.code === 'conflict')
      throw new XinuError(e.code, e.message, { reason: 'writer_taken' });
    throw e;
  }
  return { release: () => db.close() };
}
