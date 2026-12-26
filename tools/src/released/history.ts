import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../git.ts';
import { type Finding, ROOT, isMain, report } from '../lib.ts';

const KEPT_FILE = /^releases\/(\d+\.\d+\.\d+)\/./;
const LEFT_OUT = 'releases/left-out.json';

/** The files of kept releases that these lines of `git log --raw` or `git ls-tree` name, each with its content's id. */
const filesIn = (out: string, line: RegExp): { path: string; blob: string }[] =>
  out.split('\n').flatMap((l) => {
    const { path = '', blob = '' } = line.exec(l)?.groups ?? {};
    return KEPT_FILE.test(path) ? [{ path, blob }] : [];
  });

/**
 * `check:kept`: what a release has left behind is still there and the same (R-566). The other checks read the releases
 * that they find, so they would say nothing of one that a merge has lost. The history of the commit knows them all.
 * `releases/left-out.json` names one that was taken out on purpose, with the reason.
 */
export function checkHistory(repo: string): Finding[] {
  if (git(repo, ['rev-parse', '--is-shallow-repository']).trim() === 'true')
    return [{ rule: 'history-not-whole', file: 'releases', note: 'this check needs every commit' }];
  // All sides of a merge, also one of which nothing was taken over: there a release gets lost.
  const all = [
    'log',
    '--reverse',
    '--full-history',
    '-m',
    '--root',
    '--format=',
    '--raw',
    '--no-abbrev',
    '--no-renames',
  ];
  const had = filesIn(
    git(repo, [...all, 'HEAD', '--', 'releases']),
    /^:\d+ \d+ [0-9a-f]+ (?<blob>[0-9a-f]+) [A-Z]\t(?<path>.+)$/,
  ).filter(({ blob }) => !/^0+$/.test(blob));
  // Oldest first, so the first content of a path is the one that was released.
  const first = new Map<string, string>();
  for (const { path, blob } of had) if (!first.has(path)) first.set(path, blob);
  const has = new Map(
    filesIn(
      git(repo, ['ls-tree', '-r', 'HEAD', '--', 'releases']),
      /^\d+ blob (?<blob>[0-9a-f]+)\t(?<path>.+)$/,
    ).map(({ path, blob }) => [path, blob]),
  );
  const at = join(repo, LEFT_OUT);
  const leftOut = existsSync(at) ? (JSON.parse(readFileSync(at, 'utf8')) as Record<string, string>) : {};
  const isLeftOut = (path: string): boolean =>
    (leftOut[KEPT_FILE.exec(path)?.[1] ?? ''] ?? '').trim().length > 0;
  const found: Finding[] = [];
  for (const [path, blob] of first) {
    const now = has.get(path);
    if (now === blob || isLeftOut(path)) continue;
    const rule = now === undefined ? 'release-lost' : 'release-changed';
    found.push({ rule, file: path, note: 'it is made once and stays' });
  }
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

if (isMain(import.meta.url)) report('check:kept', checkHistory(process.argv[2] ?? ROOT));
