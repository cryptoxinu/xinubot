import { execFile, spawnSync } from 'node:child_process';
import {
  type Dirent,
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../errors.ts';

/** The folders of the daemon (contracts, section 12). `desktop/` is the helper's. */
const FOLDERS = [
  ...[
    'blobs',
    'home',
    'house',
    'workspaces',
    'quarantine',
    'kept',
    'extensions',
    'ledger',
    'profiles',
    'runtimes',
    'vm',
    'run',
  ],
  ...['previous', 'backup', 'restore', 'update', 'try', 'logs', 'tmp'],
] as const;

/**
 * The folders whose files the daemon and Xinu Host write themselves, so each file in them is checked. In the others
 * programs that the daemon starts write with modes of their own, or a lane keeps files it checks itself (L34).
 */
const OWN_FILES = ['blobs', 'ledger', 'run', 'logs'] as const;

export interface DataDir {
  root: string;
  database: string;
  lock: string;
  /** Xinu Host leaves this file when the owner starts everything again after a Stop. */
  startPaused: string;
  /** `xinu lock off` puts it there, also while the daemon is down. */
  lockOff: string;
  /** Bytes for nothing, given up on a full disk for what must be written all the same: a pause, a start in rescue. */
  spare: string;
  blobs: string;
  /** For what is only needed for a moment. It is emptied at every start. */
  temp: string;
}

export const dataDir = (root: string): DataDir => ({
  root,
  database: join(root, 'xinu.db'),
  lock: join(root, 'run', 'writer.lock'),
  startPaused: join(root, 'run', 'start-paused'),
  lockOff: join(root, 'run', 'lock-off'),
  spare: join(root, 'run', 'spare'),
  blobs: join(root, 'blobs'),
  temp: join(root, 'tmp'),
});

/** The folders that Xinu Host gave this process, so that a program it starts writes nothing outside the data folder. */
const ownFolders = (): Record<string, string | undefined> => {
  const { HOME, TMPDIR, XDG_CACHE_HOME } = process.env;
  return { HOME, TMPDIR, XDG_CACHE_HOME };
};

/** How many paths go to one call of `ls`: a command line has a greatest length. */
const BATCH = 1000;
/** What `ls` ends with when a path that it was given is not there. */
const GONE = process.platform === 'darwin' ? 1 : 2;

// -d: the folders themselves. -n: no look-up of names. -e (macOS): one line for each entry, after its file.
const asked = (paths: readonly string[]): [string, string[]] => [
  '/bin/ls',
  [process.platform === 'darwin' ? '-lden' : '-ldn', '--', ...paths],
];
const listing = () => ({
  ...{ encoding: 'utf8' as const, maxBuffer: 64 * 1024 * 1024 },
  env: { ...ownFolders(), LC_ALL: 'C' },
});
/** The first path of a listing with extra entries. */
function firstOf(stdout: string, status: unknown): string | undefined {
  // A file went while the others were listed, as when another daemon is at work here: 1 on a Mac, 2 on Linux.
  if (status !== 0 && status !== GONE)
    throw new XinuError('tool_failed', 'the access-control entries of the data folder could not be read');
  let path = '';
  for (const line of stdout.split('\n')) {
    if (/^ \d+: /.test(line)) return path;
    path = line.slice(line.indexOf('/'));
    if (/^\S{10}\+/.test(line)) return path;
  }
  return undefined;
}

/** The first of the paths that carries extra access-control entries. */
export function withExtraEntries(paths: readonly string[]): string | undefined {
  for (let at = 0; at < paths.length; at += BATCH) {
    const { stdout, status, error } = spawnSync(...asked(paths.slice(at, at + BATCH)), listing());
    const extra = firstOf(stdout, error === undefined ? status : error);
    if (extra !== undefined) return extra;
  }
  return undefined;
}

/** The same for a few paths while the daemon is at work, which goes on meanwhile. */
export async function extraEntriesOf(paths: readonly string[]): Promise<string | undefined> {
  const { stdout, status } = await new Promise<{ stdout: string; status: unknown }>((resolve) => {
    execFile(...asked(paths), listing(), (e, out) =>
      resolve({ stdout: out, status: e === null ? 0 : e.code }),
    );
  });
  return firstOf(stdout, status);
}

function refuse(path: string, why: string): never {
  throw new XinuError(
    'permission_missing',
    `${path} ${why}. Nothing was changed; put it right and start again.`,
  );
}

function check(path: string, kind: 'folder' | 'file'): void {
  const s = lstatSync(path, { throwIfNoEntry: false });
  // A file can go between the listing and here, as when another daemon is at work in this folder.
  if (s === undefined) return;
  const right = kind === 'folder' ? s.isDirectory() : s.isFile();
  if (!right) refuse(path, s.isSymbolicLink() ? 'is a link' : `is not a ${kind}`);
  if (s.uid !== process.getuid?.()) refuse(path, 'belongs to another account');
  const wanted = kind === 'folder' ? 0o700 : 0o600;
  if ((s.mode & 0o7777) !== wanted)
    refuse(path, `has the mode ${(s.mode & 0o7777).toString(8)}, not ${wanted.toString(8)}`);
  if (kind === 'file' && s.nlink > 1) refuse(path, 'has a second name');
}

interface Entry {
  path: string;
  kind: 'folder' | 'file';
}
/** What lies in a folder, at every depth when `deep`. A folder is checked before it is opened, so that a wrong one is named. */
function inside(dir: string, deep: boolean): Entry[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e): Entry[] => {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      if (!deep) return [];
      check(path, 'folder');
      return [{ path, kind: 'folder' }, ...inside(path, true)];
    }
    return e.isSocket() || e.name === '.DS_Store' ? [] : [{ path, kind: 'file' }];
  });
}

/**
 * Creates what is missing and checks what is there. A wrong mode, owner, link or access entry stops the start. `isCopy`: the
 * folder of a try-out, which the daemon has just made and which starts no program, so nobody is asked for access entries.
 */
export function openDataDir(root: string, { isCopy = false }: { isCopy?: boolean } = {}): DataDir {
  if (!existsSync(root)) mkdirSync(root, { recursive: true, mode: 0o700 });
  check(root, 'folder');
  const folders = FOLDERS.map((f) => join(root, f));
  for (const path of folders) {
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) {
      mkdirSync(path, { mode: 0o700 });
      // The process mask can only take rights away, but say it all the same.
      chmodSync(path, 0o700);
    }
    check(path, 'folder');
  }
  const found = [...inside(root, false), ...OWN_FILES.flatMap((f) => inside(join(root, f), true))];
  for (const { path, kind } of found) check(path, kind);
  const extra = isCopy ? undefined : withExtraEntries([root, ...folders, ...found.map((f) => f.path)]);
  if (extra !== undefined) refuse(extra, 'has extra access-control entries');
  return dataDir(root);
}

/** What was there a moment ago is gone: whoever made it has taken it away again. */
export const isAway = (e: unknown): boolean =>
  ['ENOENT', 'ENOTDIR'].includes(String((e as NodeJS.ErrnoException).code));

interface OnFolder {
  cannot: ((folder: string, error: unknown) => void) | undefined;
  enter: ((folder: string) => void) | undefined;
}
/**
 * Everything in a folder that is no folder, at every depth. A link is named and never followed: what it leads to is not
 * ours. The recursive listing of Node goes into linked folders. A folder that is gone by then is empty. `cannot` is told of
 * one that cannot be read, and without it the first one ends the listing. `enter` comes before a folder is read.
 */
export function filesBelow(
  folder: string,
  { cannot, enter }: Partial<OnFolder> = {},
): { path: string; isFile: boolean }[] {
  let entries: Dirent[];
  enter?.(folder);
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (e) {
    if (isAway(e)) return [];
    if (cannot === undefined) throw e;
    cannot(folder, e);
    return [];
  }
  return entries.flatMap((e) => {
    const path = join(folder, e.name);
    return e.isDirectory() ? filesBelow(path, { cannot, enter }) : [{ path, isFile: e.isFile() }];
  });
}

/** Makes an empty file that only the owner can read, unless it exists. */
export function touchPrivate(path: string): void {
  closeSync(openSync(path, 'a', 0o600));
}

/** Who has no right to look into a folder can delete nothing in it: a job can take it away, and copies have none to write. */
export function unlock(folder: string): void {
  chmodSync(folder, 0o700);
  for (const e of readdirSync(folder, { withFileTypes: true }))
    if (e.isDirectory()) unlock(join(folder, e.name));
}
