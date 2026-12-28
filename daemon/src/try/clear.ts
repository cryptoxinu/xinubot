import { randomBytes } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { chmod, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isAway } from '../store/datadir.ts';

/** A path may be 1024 bytes long and a name 255. A folder whose path is longer than this moves up first. */
const LONG = 600;

/**
 * Empties this folder, whatever a program that nobody knows has left in it: folders into which nobody may look, and some
 * so deep that no path leads to them. No link is followed. What cannot go stays, and all else goes; then it throws the
 * first reason. Nothing that wrote in it may run any more.
 */
export async function emptied(root: string): Promise<void> {
  const failed: unknown[] = [];
  let hasMoved = true;
  const tries = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (e) {
      if (!isAway(e)) failed.push(e);
    }
  };
  const below = async (folder: string): Promise<void> => {
    for (const e of await readdir(folder, { withFileTypes: true })) await tries(() => one(folder, e));
  };
  const one = async (folder: string, e: Dirent): Promise<void> => {
    const path = join(folder, e.name);
    if (!e.isDirectory()) return unlink(path);
    // A folder also has to be open to move, as its way up is written in it.
    await chmod(path, 0o700);
    if (folder !== root && Buffer.byteLength(path) - Buffer.byteLength(root) > LONG) {
      // It stands beside the others then, and is taken with the next round.
      await rename(path, join(root, `deep-${randomBytes(6).toString('hex')}`));
      hasMoved = true;
      return;
    }
    await below(path);
    // What is left in it has said why.
    if ((await readdir(path)).length === 0) await rmdir(path);
  };
  await chmod(root, 0o700);
  while (hasMoved) {
    hasMoved = false;
    await below(root);
  }
  if (failed.length > 0) throw failed[0];
}
