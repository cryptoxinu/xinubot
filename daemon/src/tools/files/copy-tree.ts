import { execFile } from 'node:child_process';
import {
  type Stats,
  chmodSync,
  lstatSync,
  lutimesSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
} from 'node:fs';
import { constants, copyFile, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { unlock } from '../../engine/workspace.ts';
import { XinuError, diskError } from '../../errors.ts';

/** One gigabyte to a slow disk. */
const MOST_MS = 10 * 60_000;

interface Ran {
  isOk: boolean;
  out: string;
  err: string;
}
/** It answers once the program has ended, also after a stop, so that nothing more is written then. */
const run = (args: readonly [string, ...string[]], stop?: AbortSignal): Promise<Ran> =>
  new Promise((resolve) => {
    const [program, ...rest] = args;
    const child = execFile(
      program,
      rest,
      { env: {}, timeout: MOST_MS, ...(stop === undefined ? {} : { signal: stop }) },
      (e, out, err) => {
        const answer = (): void => resolve({ isOk: e === null, out, err });
        const isGoing = child.pid !== undefined && child.exitCode === null && child.signalCode === null;
        if (isGoing) child.once('exit', answer);
        else answer();
      },
    );
  });

/** After a stop nothing goes on that is not done yet. */
export function requireNoStop(stop: AbortSignal | undefined): void {
  if (stop?.aborted === true) throw new XinuError('conflict', 'the run was stopped, and nothing was moved');
}

interface Entry {
  path: string;
  is: Stats;
}
/** What is at and under a path, a folder before what lies in it. A link is a thing of its own: nobody walks through it. */
function entriesOf(path: string): Entry[] {
  const is = lstatSync(path);
  const inside = is.isDirectory() ? readdirSync(path).flatMap((name) => entriesOf(join(path, name))) : [];
  return [{ path, is }, ...inside];
}

/**
 * A copy of a file or folder with all that belongs to it: tags, the mark of a download, times, rights, flags, and links as
 * links. `cp` of Node leaves most of that behind. On the same disk of a Mac the copy shares its bytes with the first one,
 * so it takes no time and no room until one of them goes. Both paths are absolute, so none can be an option. When it
 * fails or is stopped, nothing of it is left.
 */
export async function copyTree(from: string, to: string, stop?: AbortSignal): Promise<void> {
  if (lstatSync(to, { throwIfNoEntry: false }) !== undefined)
    throw new XinuError('conflict', `there is something at ${to} already`);
  const all = entriesOf(from);
  const other = all.find(({ is }) => !is.isFile() && !is.isDirectory() && !is.isSymbolicLink());
  // A program that copies a pipe waits until somebody writes into it.
  if (other !== undefined)
    throw new XinuError(
      'invalid_argument',
      `${other.path} is a named pipe, a socket or a device, and of that there is no copy`,
    );
  try {
    requireNoStop(stop);
    const isMac = process.platform === 'darwin';
    const { isOk, err } = await run(
      isMac ? ['/usr/bin/ditto', '--clone', from, to] : ['/bin/cp', '-a', from, to],
      stop,
    );
    requireNoStop(stop);
    if (!isOk && /no space left|quota exceeded/i.test(err))
      throw new XinuError('disk_low', 'the disk is full');
    if (!isOk) throw new Error('not copied');
    if (isMac) await addWhatDittoLeaves(all, (path) => to + path.slice(from.length), stop);
  } catch (e) {
    await removeTree(to);
    const known = diskError(e);
    if (known instanceof XinuError) throw known;
    throw new XinuError(
      'tool_failed',
      'it could not be copied with all that belongs to it; it is where it was',
    );
  }
}

/** The name of the file in which macOS keeps what belongs to this one, on a disk that has no place for it. */
const sideOf = (path: string): string => join(dirname(path), `._${basename(path)}`);

/**
 * `ditto` takes a file `._name` for what belongs to `name`: it puts that on the copy of `name` and makes no file of it.
 * Such files come out of a zip and off a USB disk, and here each of the two stays what it is. It also leaves out the
 * flags of the outermost folder, as "hidden", the times of links, and the right to run as somebody else.
 */
async function addWhatDittoLeaves(
  all: readonly Entry[],
  at: (path: string) => string,
  stop: AbortSignal | undefined,
): Promise<void> {
  const [root] = all;
  if (root === undefined) return;
  const paths = new Set(all.map((e) => e.path));
  const hasSide = (path: string): boolean =>
    paths.has(sideOf(path)) ||
    (path === root.path && lstatSync(sideOf(path), { throwIfNoEntry: false }) !== undefined);
  for (const { path, is } of all) {
    if (is.isDirectory() || !(basename(path).startsWith('._') || hasSide(path))) continue;
    requireNoStop(stop);
    if (path !== root.path) chmodSync(at(dirname(path)), 0o700);
    await rm(at(path), { force: true });
    if (is.isSymbolicLink()) symlinkSync(readlinkSync(path), at(path));
    else await copyFile(path, at(path), constants.COPYFILE_EXCL);
  }
  // What lies in a folder comes first, for each change in it gives the folder a new time.
  for (const { path, is } of all.toReversed()) {
    const now = lstatSync(at(path));
    if (!is.isSymbolicLink() && now.mode !== is.mode) chmodSync(at(path), is.mode & 0o7777);
    if (now.mtimeMs !== is.mtimeMs) lutimesSync(at(path), is.atimeMs / 1000, is.mtimeMs / 1000);
  }
  if (!root.is.isDirectory()) return;
  const flags = (await run(['/usr/bin/stat', '-f', '%Of', root.path])).out.trim();
  if (/^[0-7]*[1-7][0-7]*$/.test(flags)) await run(['/usr/bin/chflags', flags, at(root.path)]);
}

/** Takes such a copy away, though its flags or rights say that nobody may. */
export async function removeTree(copy: string): Promise<void> {
  const what = lstatSync(copy, { throwIfNoEntry: false });
  if (what === undefined) return;
  if (process.platform === 'darwin') {
    await run(['/usr/bin/chflags', '-RP', 'nouchg', copy]);
    await run(['/bin/chmod', '-RPN', copy]);
  }
  if (what.isDirectory()) unlock(copy);
  await rm(copy, { recursive: true, force: true });
}
