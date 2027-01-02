import { statfsSync } from 'node:fs';
import { XinuError } from '../errors.ts';
import type { DataDir } from './datadir.ts';
import type { SqlDriver } from './driver.ts';
import { touchPrivate } from './datadir.ts';
import { openDatabase } from './driver-node-sqlite.ts';

/** Two that start in the same moment can disturb each other. Each try takes far less than a millisecond. */
const TRIES = 1000;
/**
 * Below this nothing on this disk works. A full volume of APFS still speaks of 34 MB, of which nobody gets any, and SQLite
 * cannot make the files that it works with.
 */
export const NO_ROOM = 50 * 1000 ** 2;

/**
 * Makes this process the only writer until it ends or lets go. The lock is a transaction held open on an empty SQLite
 * file, so it vanishes with the process and a crash never leaves one behind.
 *
 * Nobody waits for it. SQLite would, by sleeping: it counts the time it asked for and not the time that went by, and a
 * busy Mac makes each short sleep many times longer, so that a wait of 200 ms has taken 1,517.
 *
 * It is the first thing that a start writes, and SQLite says of a full disk only that it cannot open a file.
 */
export function takeWriterLock(dir: DataDir, free = roomIn): { release(): void } {
  try {
    return lockOf(dir);
  } catch (e) {
    const isHeld = e instanceof XinuError && e.code === 'conflict';
    throw !isHeld && free(dir.root) < NO_ROOM ? new XinuError('disk_low', 'the disk is full') : e;
  }
}
const roomIn = (folder: string): number => {
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
};

function lockOf(dir: DataDir): { release(): void } {
  touchPrivate(dir.lock);
  const db = openDatabase(dir.lock, { waitMs: 0 });
  try {
    for (let left = TRIES; !took(db); left--) {
      // Xinu Host reads the reason and waits for the other one, as for a port that is taken.
      if (left === 0 || held(db))
        throw new XinuError('conflict', 'another process holds the database', { reason: 'writer_taken' });
    }
  } catch (e) {
    db.close();
    throw e;
  }
  return { release: () => db.close() };
}

const free = (fn: () => void): boolean => {
  try {
    fn();
    return true;
  } catch (e) {
    if (e instanceof XinuError && e.code === 'conflict') return false;
    throw e;
  }
};
const took = (db: SqlDriver): boolean => free(() => db.exec('BEGIN EXCLUSIVE'));
/**
 * Whoever has the lock lets nobody read. One that is only trying does so too for an instant, but then it is refused by
 * nobody else, so of all that start together one always gets it.
 */
const held = (db: SqlDriver): boolean => !free(() => db.exec('SELECT count(*) FROM sqlite_schema'));
