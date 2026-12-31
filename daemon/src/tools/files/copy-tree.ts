import { execFile } from 'node:child_process';
import { type Stats, chmodSync, constants, lstatSync, lutimesSync, readdirSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { unlock } from '../../engine/workspace.ts';
import { Quoted, XinuError, diskError } from '../../errors.ts';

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

/** `ditto` leaves out what network disks name `.nfs…` and `.afpDeleted…`, as its manual says. */
const LEFT_OUT = /^\.(?:_|nfs|afpDeleted)/;
/**
 * Whether `ditto` would not copy all of them. A file named `._name`, out of a zip or off a USB disk, it takes for what
 * belongs to `name`, also when it stands beside the first, and makes no file of it.
 */
function leavesOut(all: readonly Entry[], from: string): boolean {
  const beside = join(dirname(from), `._${basename(from)}`);
  return (
    all.some(({ path }) => LEFT_OUT.test(basename(path))) ||
    lstatSync(beside, { throwIfNoEntry: false }) !== undefined
  );
}

/**
 * A copy of a file or folder with all that belongs to it: tags, the mark of a download, times, rights, flags, and links as
 * links. `cp` of Node leaves most of that behind. On the same disk of a Mac the copy shares its bytes with the first one,
 * so it takes no time and no room until one of them goes. Both paths are absolute, so none can be an option. When it
 * fails or is stopped, nothing of it is left. What stands at `to` before is not touched. `isOurs`: as for `removeTree`.
 */
export async function copyTree(
  from: string,
  to: string,
  stop?: AbortSignal,
  isOurs?: () => boolean,
): Promise<void> {
  if (lstatSync(to, { throwIfNoEntry: false }) !== undefined)
    throw new XinuError('conflict', `there is something at ${to} already`);
  const all = entriesOf(from);
  const other = all.find(({ is }) => !is.isFile() && !is.isDirectory() && !is.isSymbolicLink());
  // A program that copies a pipe waits until somebody writes into it.
  if (other !== undefined) {
    const no = `${other.path} is a named pipe, a socket or a device, and of that there is no copy`;
    const e = new XinuError('invalid_argument', no);
    // Of what lies in a folder nobody knows who has named it. What was asked for is known by its name already.
    throw other.path === from ? e : new Quoted(e);
  }
  try {
    requireNoStop(stop);
    const isMac = process.platform === 'darwin';
    // `cp` keeps those as they are, but it writes each byte again: its own way to share them leaves out the rules of access.
    const isShared = isMac && !leavesOut(all, from);
    const { isOk, err } = await run(
      isShared ? ['/usr/bin/ditto', '--clone', from, to] : ['/bin/cp', '-a', from, to],
      stop,
    );
    requireNoStop(stop);
    if (!isOk && /no space left|quota exceeded/i.test(err))
      throw new XinuError('disk_low', 'the disk is full');
    if (!isOk) throw new Error('not copied');
    addWhatIsLeft(all, from, to);
    if (isMac && all[0]?.is.isDirectory() === true) await addFlags(from, to);
  } catch (e) {
    await removeTree(to, isOurs);
    throw notCopied(e);
  }
}
/** Why there is no copy, in words for whoever asked for one. */
export function notCopied(e: unknown): XinuError {
  const known = diskError(e);
  if (known instanceof XinuError) return known;
  return new XinuError(
    'tool_failed',
    'it could not be copied with all that belongs to it; it is where it was',
  );
}

/**
 * On a disk that has no place for tags, as exFAT, macOS writes them into a file `._name` beside `name`. The copy then has
 * one that the first did not have, and that belongs to it.
 */
const isOfTheDisk = (path: string, names: ReadonlySet<string>): boolean => {
  const name = basename(path);
  return name.startsWith('._') && names.has(join(dirname(path), name.slice(2)));
};
const kindOf = (is: Stats): number => is.mode & constants.S_IFMT;

/**
 * The times of links, and the right to run as somebody else. It goes by what is in the copy: where a link came into the
 * place of a file or a folder meanwhile, a change of rights would go through it to something elsewhere.
 */
function addWhatIsLeft(all: readonly Entry[], from: string, to: string): void {
  const before = new Map(all.map(({ path, is }) => [path.slice(from.length), is]));
  const there = entriesOf(to);
  const names = new Set(there.map(({ path }) => path));
  // What lies in a folder comes first, for the folder can be closed to changes.
  for (const { path, is: now } of there.toReversed()) {
    const is = before.get(path.slice(to.length));
    if (is === undefined && now.isFile() && isOfTheDisk(path, names)) continue;
    if (is === undefined || kindOf(is) !== kindOf(now))
      throw new XinuError('conflict', `${from} has changed meanwhile. Nothing was moved`);
    if (now.isSymbolicLink()) lutimesSync(path, is.atime, is.mtime);
    else if (now.mode !== is.mode) chmodSync(path, is.mode & 0o7777);
  }
}

/** Those of the outermost folder, as "hidden", which `ditto` leaves behind. */
async function addFlags(from: string, to: string): Promise<void> {
  const flags = (await run(['/usr/bin/stat', '-f', '%Of', from])).out.trim();
  if (/^[0-7]*[1-7][0-7]*$/.test(flags)) await run(['/usr/bin/chflags', flags, to]);
}

/** A copy bears the rules of the first one, also one against deleting it. */
export async function dropRules(copy: string): Promise<void> {
  if (process.platform !== 'darwin') return;
  await run(['/usr/bin/chflags', '-RP', 'nouchg', copy]);
  await run(['/bin/chmod', '-RPN', copy]);
}

/**
 * Takes such a copy away, though its flags or rights say that nobody may. `isOurs`: asked first, and once more after those
 * are gone, for that takes a while, and something else can have come to stand there.
 */
export async function removeTree(copy: string, isOurs: () => boolean = () => true): Promise<void> {
  if (lstatSync(copy, { throwIfNoEntry: false }) === undefined || !isOurs()) return;
  await dropRules(copy);
  const what = lstatSync(copy, { throwIfNoEntry: false });
  if (what === undefined || !isOurs()) return;
  if (!what.isDirectory()) return rmSync(copy, { force: true });
  unlock(copy);
  await rm(copy, { recursive: true, force: true });
}
