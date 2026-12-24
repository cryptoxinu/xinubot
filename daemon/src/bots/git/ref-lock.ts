import { linkSync, lstatSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { diskError } from '../../errors.ts';
import { FRESH, flushFolder, freshFile } from './objects.ts';

/** As long as git itself waits for a lock. Everything stands still meanwhile, so it is short. */
const TRIES = 10;
const PAUSE_MS = 10;
const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** Nobody else writes the file while it is held. */
export interface RefLock {
  /** The file says now what the lock was made with. */
  put(): void;
  /** Lets go of it. After `put` it does nothing. */
  release(): void;
}

/**
 * Takes a file of `.git` as git does: whoever makes `<file>.lock` has it, and puts it in its place at the end. Null when
 * git, or a crash of git, keeps it: that lock is not ours to remove.
 */
export function lockFile(path: string, data: string): RefLock | null {
  const lock = `${path}.lock`;
  clearOurs(dirname(path), lock);
  const fresh = freshFile(path, data);
  const release = (): void => {
    if (isSame(lock, fresh)) rmSync(lock, { force: true });
    rmSync(fresh, { force: true });
  };
  try {
    for (let i = 0; !isTaken(fresh, lock); i++) {
      if (i === TRIES) {
        release();
        return null;
      }
      Atomics.wait(sleeper, 0, 0, PAUSE_MS);
    }
  } catch (e) {
    release();
    throw diskError(e);
  }
  return {
    release,
    put() {
      renameSync(lock, path);
      flushFolder(dirname(path));
    },
  };
}

/** A lock of ours is a second name of a file of ours beside it. That is how one is known that a crash left behind. */
function isTaken(fresh: string, lock: string): boolean {
  try {
    linkSync(fresh, lock);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}
const isSame = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map((path) => lstatSync(path, { throwIfNoEntry: false }));
  return x !== undefined && y !== undefined && x.ino === y.ino && x.dev === y.dev;
};
/** One process works here, and it holds no lock when it takes one, so what is left of ours is of one that has ended. */
function clearOurs(folder: string, lock: string): void {
  const left = readdirSync(folder)
    .filter((name) => name.startsWith(FRESH))
    .map((name) => join(folder, name));
  if (left.some((path) => isSame(lock, path))) rmSync(lock, { force: true });
  for (const path of left) rmSync(path, { force: true });
}
