import { execFile } from 'node:child_process';
import { lstatSync, lutimesSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { unlock } from '../../engine/workspace.ts';
import { XinuError } from '../../errors.ts';

/** One gigabyte to a slow disk. */
const MOST_MS = 10 * 60_000;

interface Ran {
  isOk: boolean;
  out: string;
  err: string;
}
const run = (program: string, ...args: string[]): Promise<Ran> =>
  new Promise((resolve) => {
    execFile(program, args, { env: {}, timeout: MOST_MS }, (e, out, err) =>
      resolve({ isOk: e === null, out, err }),
    );
  });

/**
 * A copy of a file or folder with all that belongs to it: tags, the mark of a download, times, rights, flags, and links as
 * links. `cp` of Node leaves most of that behind. On the same disk of a Mac the copy shares its bytes with the first one,
 * so it takes no time and no room until one of them goes. Both paths are absolute, so none can be an option.
 */
export async function copyTree(from: string, to: string): Promise<void> {
  if (lstatSync(to, { throwIfNoEntry: false }) !== undefined)
    throw new XinuError('conflict', `there is something at ${to} already`);
  const { isOk, err } = await (process.platform === 'darwin'
    ? run('/usr/bin/ditto', '--clone', from, to)
    : run('/bin/cp', '-a', from, to));
  if (isOk) return process.platform === 'darwin' ? addWhatDittoLeaves(from, to) : undefined;
  await removeTree(to);
  if (/no space left|quota exceeded/i.test(err)) throw new XinuError('disk_low', 'the disk is full');
  throw new XinuError(
    'tool_failed',
    'it could not be copied with all that belongs to it; it is where it was',
  );
}

/** The flags of the outermost folder, as "hidden", and the times of links. */
async function addWhatDittoLeaves(from: string, to: string): Promise<void> {
  if (!lstatSync(from).isDirectory()) return;
  const flags = (await run('/usr/bin/stat', '-f', '%Of', from)).out.trim();
  if (/^[0-7]*[1-7][0-7]*$/.test(flags)) await run('/usr/bin/chflags', flags, to);
  for (const e of readdirSync(from, { recursive: true, withFileTypes: true })) {
    if (!e.isSymbolicLink()) continue;
    const link = join(e.parentPath, e.name);
    const { atime, mtime } = lstatSync(link);
    lutimesSync(to + link.slice(from.length), atime, mtime);
  }
}

/** Takes such a copy away, though its flags or rights say that nobody may. */
export async function removeTree(copy: string): Promise<void> {
  const what = lstatSync(copy, { throwIfNoEntry: false });
  if (what === undefined) return;
  if (process.platform === 'darwin') {
    await run('/usr/bin/chflags', '-RP', 'nouchg', copy);
    await run('/bin/chmod', '-RPN', copy);
  }
  if (what.isDirectory()) unlock(copy);
  await rm(copy, { recursive: true, force: true });
}
