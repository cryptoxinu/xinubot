import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { git } from './git.ts';

/** What a check has read and found nothing in, by keys that stand for one content each. A find is never written down. */
export interface Clean {
  has: (key: string) => boolean;
  add: (keys: readonly string[]) => void;
}

/**
 * The id that git gives a content. Only what has its right id is remembered: git answers with nothing for a content that
 * is not here, and that must not stand for the content itself.
 */
export const blobId = (content: Buffer): string =>
  createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');

/** A digest, so that the memory holds no name of a file either: a name may be the very thing that must not be written down. */
export const contentKey = (blob: string, path: string): string =>
  createHash('sha256').update(`${blob} ${path}`).digest('hex').slice(0, 32);

const sumOf = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The keys in a file of this check. One that is missing, cut off or changed holds none. */
function keysIn(file: string): string[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const end = text.indexOf('\n');
  const body = text.slice(end + 1);
  return end === -1 || text.slice(0, end) !== sumOf(body) ? [] : body.split('\0');
}

/**
 * The memory of one check on this machine, for all worktrees of a repository. `program` names every file that decides what
 * is a find. Their text is part of the name of the memory, so any change begins an empty one.
 */
export function cleanIn(repo: string, check: string, program: readonly string[]): Clean {
  const digest = createHash('sha256').update(process.version);
  for (const f of program) digest.update(createHash('sha256').update(readFileSync(f)).digest());
  const folder = join(resolve(repo, git(repo, ['rev-parse', '--git-common-dir']).trim()), 'xinu-clean');
  const file = join(folder, `${check}-${digest.digest('hex').slice(0, 32)}`);
  const known = new Set(keysIn(file));
  return {
    has: (key) => known.has(key),
    add(keys) {
      const fresh = keys.filter((key) => !known.has(key));
      if (fresh.length === 0) return;
      for (const key of fresh) known.add(key);
      // Another run may have written since. The file is replaced as a whole, so nobody ever reads a half of it.
      const body = [...new Set([...keysIn(file), ...known])].join('\0');
      mkdirSync(folder, { recursive: true });
      const next = `${file}.${process.pid}`;
      writeFileSync(next, `${sumOf(body)}\n${body}`);
      renameSync(next, file);
    },
  };
}

/** GitHub reads everything each time, whatever lies there. */
export const isRemembering = (env: NodeJS.ProcessEnv): boolean =>
  env['CI'] === undefined && env['GITHUB_ACTIONS'] === undefined;
