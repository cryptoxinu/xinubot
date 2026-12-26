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
 * Everything that came into `from` and is in none of `without`: a branch by its merge, also one that came through a branch
 * of many, and a request that was squashed, as one commit. `through`: the branch of many, for what was written there
 * itself. What it only took over from `main` came in by another name.
 */
function brought(
  repo: string,
  o: { from: string; without: readonly string[]; owner: string; through?: string },
): Brought[] {
  const { from, without, owner, through } = o;
  const files = (...which: string[]): string[] =>
    lines(git(repo, ['log', '--no-merges', '--format=', '--name-only', ...which]));
  const range = [from, '--not', ...without];
  const own = through === undefined ? [] : [{ name: through, files: files('--first-parent', ...range) }];
  const all = lines(git(repo, ['log', '--first-parent', '--format=%H %P\t%s', ...range]));
  return all.reduce<Brought[]>((found, line) => {
    const [ids = '', subject = ''] = line.split('\t');
    const [hash = '', first = '', second] = ids.split(' ');
    const short = hash.slice(0, 12);
    if (second === undefined) {
      // GitHub writes the number of the request behind its words.
      const name = /\((#\d+)\)$/.exec(subject)?.[1] ?? short;
      return through === undefined ? [...found, { name, files: files('--max-count=1', hash) }] : found;
    }
    const its = { from: second, without: [...without, first] };
    const [, whose = '', request] = /^Merge pull request \S+ from ([^/\s]+)\/(\S+)$/.exec(subject) ?? [];
    // What a release or a repair of ours brings is in its own notes. Anybody can call a branch of theirs so.
    const isOurs = whose.toLowerCase() === owner.toLowerCase();
    if (request !== undefined && isOurs && /^(?:release|repair)\//.test(request)) return found;
    if (request !== undefined) return [...found, ...brought(repo, { ...its, owner, through: request })];
    const name = /^Merge (?:branch ')?([\w.-]+(?:\/[\w.-]+)+)/.exec(subject)?.[1] ?? short;
    return [...found, { name, files: files(its.from, '--not', ...its.without) }];
  }, own);
}

/** What changed an app or a recipe since a version, and told nobody. `owner`: whose repository it is. */
export function silent(
  repo: string,
  { from, since, owner }: { from: string; since: string; owner: string },
  told: ReadonlySet<string>,
): string[] {
  const names = brought(repo, { from, without: [since], owner }).flatMap(({ name, files }) => {
    const isTold = told.has(name) || files.some((f) => f.startsWith(`${NEXT}/`));
    return !isTold && files.some((f) => SEEN.test(f)) ? [name] : [];
  });
  return [...new Set(names)];
}
