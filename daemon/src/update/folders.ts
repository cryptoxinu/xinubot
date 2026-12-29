import { constants, type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { type FileHandle, copyFile, open } from 'node:fs/promises';
import { join } from 'node:path';
import { flushFolder } from '../bots/git/objects.ts';
import { isAway } from '../store/datadir.ts';

/** A folder that the copy takes with all that is in it, and that a way back returns to its place. */
export interface HeldFolder {
  /**
   * Files of this Mac and not of the time: a key, say. They are never copied, stay where they are in a way back, and are
   * in nothing that is put aside. By their name in the folder itself.
   */
  stays?: RegExp;
}
export type CopyUse =
  /** The database, the files it refers to and the history of `home/` each have their own way into the copy. */
  'own' | HeldFolder | { out: string };

/**
 * What the copy from before an update holds (R-542), for every path of the data folder. The test `folders` fails for one
 * that is not here: who adds a folder decides whether a way back returns it. To join, write whole files that take their
 * place by renaming, as the bots stand still while the copy is made but other programs may not. A build that writes them
 * in a new form brings a migration, also an empty one: by that alone it is known that the build before cannot read them.
 */
export const COPIED: Readonly<Record<string, CopyUse>> = {
  // The vault is in here: its envelopes are rows, sealed as they are, and its keys are with Xinu Host.
  'xinu.db': 'own',
  'blobs/': 'own',
  'home/': 'own',
  // The keys to a simulated house lie beside it; those to a real one are with Xinu Host.
  'house/': { stays: /^simulated/ },
  'ledger/revocations.jsonl': { out: 'it only grows, and is what a way back is measured by' },
  'workspaces/<run>/': { out: 'scratch of a run, and a way back ends every run' },
  'work/file-jobs/<job>/': { out: 'scratch of a job, and one that was cut off is not begun again' },
  // `copyFolder` leaves out links and halves, and these are the owner's own folders, whole. The rows of before find them
  // there, and those of after are swept.
  'kept/<row>/': { out: 'copies of what went to the Trash, which stay in their place for Undo' },
  'quarantine/': { out: 'downloads that nobody trusts, for a short time' },
  'extensions/<id>/<digest>/': { out: 'pinned by their digest, so an older one lies beside a newer one' },
  'profiles/<space>/': {
    out: 'the sign-ins of the browser; a way back asks for each of them again, and the folders are cleared at the next use',
  },
  'claude/logins/<account>/': {
    out: 'a plan sign-in of this Mac; a way back signs the account out and the owner signs in again',
  },
  'runtimes/': { out: 'installed again, and the owner signs in again to what has its sign-in there' },
  'vm/': { out: 'installed again' },
  'run/': { out: 'belongs to a running process' },
  'run/mac-files/': { out: "on its way to or from a bot's own Mac, which a way back does not change" },
  'run/mac-work/': { out: "on its way to or from the work in a bot's own Mac, and emptied at each start" },
  'previous/': { out: 'the copy itself, and what was put aside' },
  'update/': { out: 'the update itself' },
  'try/': { out: 'a try-out, which an update ends (R-569)' },
  'backup/': { out: 'plain copies while a backup is under way' },
  'restore/': { out: 'plain copies while a restore is under way' },
  'exports/': { out: 'made again within the day that the owner has signed for' },
  'backup-index.json': { out: 'what lies at the destination, which a way back does not change' },
  'desktop/act-journal.jsonl': { out: 'what was done on this Mac, which a way back does not undo' },
  'logs/': { out: 'what happened, which a way back does not undo' },
  'tmp/': { out: 'scratch of what runs' },
};

const isHeld = (use: CopyUse): use is HeldFolder => typeof use === 'object' && !('out' in use);
/** The folders of the list, by name. */
export const HELD: Readonly<Record<string, HeldFolder>> = Object.fromEntries(
  Object.entries(COPIED).flatMap(([path, use]) => (isHeld(use) ? [[path.replace(/\/$/, ''), use]] : [])),
);

/** Clones where the volume can, and copies where it cannot. */
export async function cloneFile(from: string, to: string): Promise<void> {
  await copyFile(from, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
  const file = await open(to, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

/** What is on its way to its place: the file that it will be is there already, or never was. */
const isHalf = (name: string): boolean => /\.(new|part|tmp)$/.test(name);

/** macOS refuses a link in any part of the path (`O_NOFOLLOW_ANY`); elsewhere it can be the last part alone. */
const NO_LINK = process.platform === 'darwin' ? 0x2000_0000 : constants.O_NOFOLLOW;

/**
 * Copies a file through the one opened, and only when that is a file. The program whose folder it is may put a link in its
 * place after it was listed. False: it is none.
 */
export async function copyOwn(from: string, to: string): Promise<boolean> {
  let file: FileHandle;
  try {
    file = await open(from, constants.O_RDONLY | constants.O_NONBLOCK | NO_LINK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ELOOP') return false;
    throw e;
  }
  try {
    const about = await file.stat();
    if (!about.isFile()) return false;
    const copy = await open(to, 'wx', about.mode & 0o777);
    try {
      await copy.writeFile(file.createReadStream({ autoClose: false }));
      await copy.sync();
    } finally {
      await copy.close();
    }
    return true;
  } finally {
    await file.close();
  }
}

/** A folder that is not there makes an empty one. A link is left out: what it leads to is not ours. */
export async function copyFolder(from: string, to: string, stays?: RegExp): Promise<void> {
  // The way to the folder is ours and may lead over a link. What lies in it may not.
  await copyBelow(existsSync(from) ? realpathSync(from) : from, to, stays);
}
async function copyBelow(from: string, to: string, stays?: RegExp): Promise<void> {
  mkdirSync(to, { mode: 0o700 });
  let entries: Dirent[] = [];
  try {
    entries = readdirSync(from, { withFileTypes: true });
  } catch (e) {
    if (!isAway(e)) throw e;
  }
  for (const e of entries) {
    const [here, there] = [join(from, e.name), join(to, e.name)];
    if (stays?.test(e.name) === true) continue;
    if (e.isDirectory()) await copyBelow(here, there);
    else if (e.isFile() && !isHalf(e.name)) {
      try {
        await copyOwn(here, there);
      } catch (error) {
        // Its program has taken it away since it was listed.
        if (!isAway(error)) throw error;
      }
    }
  }
  flushFolder(to);
}

/** The bytes of a folder; 0 for none. What cannot be read counts as nothing: no way back stops for a number. */
export function sizeOf(folder: string): number {
  let sum = 0;
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const path = join(folder, e.name);
    if (e.isDirectory()) sum += sizeOf(path);
    else sum += lstatSync(path, { throwIfNoEntry: false })?.size ?? 0;
  }
  return sum;
}
