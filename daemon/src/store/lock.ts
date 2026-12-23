import type { DataDir } from './datadir.ts';
import { touchPrivate } from './datadir.ts';
import { openDatabase } from './driver-node-sqlite.ts';

/** The brief gives a second one second to be refused, and SQLite takes a little longer than it is told to. */
const WAIT_MS = 500;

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
    throw e;
  }
  return { release: () => db.close() };
}
