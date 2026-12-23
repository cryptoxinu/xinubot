import { execFileSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../errors.ts';

/** The folders of the daemon (contracts, section 12). `desktop/` is the helper's. */
const FOLDERS = [
  ...[
    'blobs',
    'home',
    'workspaces',
    'quarantine',
    'extensions',
    'ledger',
    'profiles',
    'runtimes',
    'vm',
    'run',
  ],
  ...['previous', 'backup', 'restore', 'logs'],
] as const;

export interface DataDir {
  root: string;
  database: string;
  lock: string;
  /** Xinu Host leaves this file when the owner starts everything again after a Stop. */
  startPaused: string;
  blobs: string;
}

export const dataDir = (root: string): DataDir => ({
  root,
  database: join(root, 'xinu.db'),
  lock: join(root, 'run', 'writer.lock'),
  startPaused: join(root, 'run', 'start-paused'),
  blobs: join(root, 'blobs'),
});

/** Those of the paths that carry extra access-control entries. */
function withExtraEntries(paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  // -d: the folders themselves. -n: no look-up of names. -e (macOS): one line for each entry, after its file.
  const flags = process.platform === 'darwin' ? '-lden' : '-ldn';
  const lines = execFileSync('/bin/ls', [flags, '--', ...paths], {
    encoding: 'utf8',
    env: { LC_ALL: 'C' },
    maxBuffer: 64 * 1024 * 1024,
  }).split('\n');
  const found: string[] = [];
  let file = -1;
  for (const line of lines) {
    const entry = /^ \d+: /.test(line);
    if (!entry && line !== '') file += 1;
    if (entry || /^\S{10}\+/.test(line)) found.push(line.slice(line.indexOf('/')));
    if (entry) found[found.length - 1] = paths[file] ?? '';
  }
  return found;
}

function refuse(path: string, why: string): never {
  throw new XinuError(
    'permission_missing',
    `${path} ${why}. Nothing was changed; put it right and start again.`,
  );
}

function check(path: string, kind: 'folder' | 'file'): void {
  const s = lstatSync(path);
  const right = kind === 'folder' ? s.isDirectory() : s.isFile();
  if (!right) refuse(path, s.isSymbolicLink() ? 'is a link' : `is not a ${kind}`);
  if (s.uid !== process.getuid?.()) refuse(path, 'belongs to another account');
  const wanted = kind === 'folder' ? 0o700 : 0o600;
  if ((s.mode & 0o7777) !== wanted)
    refuse(path, `has the mode ${(s.mode & 0o7777).toString(8)}, not ${wanted.toString(8)}`);
  if (kind === 'file' && s.nlink > 1) refuse(path, 'has a second name');
}

/** Creates what is missing and checks what is there. A wrong mode, owner, link or access entry stops the start. */
export function openDataDir(root: string): DataDir {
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
  const files = [root, join(root, 'run'), join(root, 'ledger')].flatMap((dir) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.isDirectory() && !e.isSocket() && e.name !== '.DS_Store')
      .map((e) => join(dir, e.name)),
  );
  for (const path of files) check(path, 'file');
  const extra = withExtraEntries([root, ...folders, ...files])[0];
  if (extra !== undefined) refuse(extra, 'has extra access-control entries');
  return dataDir(root);
}

/** Makes an empty file that only the owner can read, unless it exists. */
export function touchPrivate(path: string): void {
  closeSync(openSync(path, 'a', 0o600));
}
