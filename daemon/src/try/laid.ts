import { type Hash, createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  readlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { XinuError } from '../errors.ts';

const PART = 1024 * 1024;

export const notOurs = (what: string): XinuError =>
  new XinuError('tool_failed', `the app that was laid for a try-out was changed: ${what}`, {
    reason: 'changed',
  });

/** Whether a path lies in this folder, or is it. Both are whole paths. */
export const isBelow = (path: string, folder: string): boolean => {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith('../') && !isAbsolute(way);
};

/**
 * One digest for all that is in an app: each name, what kind of thing it is, whether it can be started, and what is in it.
 * Xinu Host has checked the app when it laid it, and by this it is known at each later start that it is still that one.
 */
export function digestOfLaid(app: string): string {
  if (lstatSync(app, { throwIfNoEntry: false })?.isDirectory() !== true) throw notOurs('it is no folder');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(PART);
  const add = (...words: string[]): void => void hash.update(`${JSON.stringify(words)}\n`);
  const into = (folder: string): void => {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      const s = lstatSync(path);
      const at = relative(app, path);
      if (s.isDirectory()) {
        add('folder', at, String(s.mode & 0o7777));
        into(path);
      } else if (s.isSymbolicLink()) {
        const to = readlinkSync(path);
        if (isAbsolute(to) || !isBelow(resolve(dirname(path), to), app))
          throw notOurs('a link leads out of it');
        add('link', at, to);
      } else if (s.isFile()) {
        add('file', at, String(s.mode & 0o7777), String(s.size));
        addFile(hash, path, buffer);
      } else throw notOurs('something in it is no file');
    }
  };
  into(app);
  return hash.digest('hex');
}

function addFile(hash: Hash, path: string, buffer: Buffer): void {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(file).isFile()) throw notOurs('something in it is no file');
    for (let n = readSync(file, buffer); n > 0; n = readSync(file, buffer))
      hash.update(buffer.subarray(0, n));
  } finally {
    closeSync(file);
  }
}
