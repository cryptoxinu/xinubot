import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '../git.ts';
import { NEXT } from './notes.ts';

export const lines = (text: string): string[] => text.split('\n').filter((l) => l !== '');
export const has = (repo: string, args: readonly string[]): boolean => {
  try {
    git(repo, args);
    return true;
  } catch {
    return false;
  }
};

/** Does something in a folder of its own that holds this commit. The folder of whoever runs the act stays as it is. */
export function inTree<T>(repo: string, commit: string, does: (root: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-release-'));
  const root = join(folder, 'tree');
  try {
    git(repo, ['worktree', 'add', '--quiet', '--detach', root, commit]);
    return does(root);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    git(repo, ['worktree', 'prune']);
  }
}

/** Where a change is one that the owner sees or a bot can do. */
const SEEN = /^(?:apps|recipes)\/(?!.*\/Tests\/)/;

/** What came into `main` as one thing: by which name a note can speak of it, and the files that it changed. */
interface Brought {
  name: string;
  files: string[];
}
/**
 * Everything that came into `from` after `since`: a branch by its merge, also one that came through a branch of many, and
 * a request that was squashed, as one commit. `through`: the branch of many, for what was written there itself.
 */
function brought(repo: string, from: string, since: string, through?: string): Brought[] {
  const files = (...which: string[]): string[] =>
    lines(git(repo, ['log', '--no-merges', '--format=', '--name-only', ...which]));
  const range = `${since}..${from}`;
  const own = through === undefined ? [] : [{ name: through, files: files('--first-parent', range) }];
  const all = lines(git(repo, ['log', '--first-parent', '--format=%H %P\t%s', range]));
  return all.reduce<Brought[]>((found, line) => {
    const [ids = '', subject = ''] = line.split('\t');
    const [hash = '', first = '', second] = ids.split(' ');
    const short = hash.slice(0, 12);
    if (second === undefined) {
      // GitHub writes the number of the request behind its words.
      const name = /\((#\d+)\)$/.exec(subject)?.[1] ?? short;
      return through === undefined ? [...found, { name, files: files('--max-count=1', hash) }] : found;
    }
    const request = /^Merge pull request \S+ from [^/\s]+\/(\S+)$/.exec(subject)?.[1];
    // What a release or a repair brings is in its own notes.
    if (request !== undefined && /^(?:release|repair)\//.test(request)) return found;
    if (request !== undefined) return [...found, ...brought(repo, second, first, request)];
    const name = /^Merge (?:branch ')?([\w.-]+(?:\/[\w.-]+)+)/.exec(subject)?.[1] ?? short;
    return [...found, { name, files: files(`${first}..${second}`) }];
  }, own);
}

/** What changed an app or a recipe since a version, and told nobody. */
export function silent(repo: string, from: string, since: string, told: ReadonlySet<string>): string[] {
  const names = brought(repo, from, since).flatMap(({ name, files }) => {
    const isTold = told.has(name) || files.some((f) => f.startsWith(`${NEXT}/`));
    return !isTold && files.some((f) => SEEN.test(f)) ? [name] : [];
  });
  return [...new Set(names)];
}
