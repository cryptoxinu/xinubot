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

/** The merges that brought a branch into `main` after `since`, also those that came through a branch of many. */
function branches(repo: string, from: string, since: string): { name: string; range: string }[] {
  const out = git(repo, ['log', '--first-parent', '--merges', '--format=%H %P\t%s', `${since}..${from}`]);
  return lines(out).flatMap((line) => {
    const [ids = '', subject = ''] = line.split('\t');
    const [hash = '', first = '', second = ''] = ids.split(' ');
    if (/^Merge pull request /.test(subject)) return branches(repo, second, first);
    const name = /^Merge (?:branch ')?([\w.-]+(?:\/[\w.-]+)+)/.exec(subject)?.[1] ?? hash.slice(0, 12);
    return [{ name, range: `${first}..${second}` }];
  });
}

/** The branches that changed an app or a recipe since a version, and told nobody. */
export function silent(repo: string, from: string, since: string, told: ReadonlySet<string>): string[] {
  const names = branches(repo, from, since).flatMap(({ name, range }) => {
    if (told.has(name)) return [];
    const files = lines(git(repo, ['log', '--no-merges', '--format=', '--name-only', range]));
    const isTold = files.some((f) => f.startsWith(`${NEXT}/`));
    return !isTold && files.some((f) => SEEN.test(f)) ? [name] : [];
  });
  return [...new Set(names)];
}
