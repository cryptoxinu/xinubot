/**
 * Searches a finished repository before it is shown to anybody: the files as they are, every version of them in the whole
 * history, their names, the messages and people of all commits and tags, and the names of all branches.
 *
 *   node tools/src/clean-check.ts <folder> [--words <file>] [--without-words]
 *
 * It looks for private words, for secrets and by every rule of `leaks.ts`, and prints the rule and the place, never what
 * stands there. The list of private words stays on the owner's own computer, so a runner of GitHub has none: it says
 * `--without-words`, and the last line then says what was not searched. It changes nothing and sends nothing.
 */
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { git, tags, treeFiles } from './git.ts';
import { applyAllow, loadAllow, scanTags, scanText, scanTree } from './leaks.ts';
import { type Finding, isMain, report } from './lib.ts';
import { type Lines, checkOutgoing, decoded, wordIn, wordsIn, wordsInAnnotation } from './pre-push.ts';
import { privateWords, wordFinder } from './private-words.ts';
import { scanPieces, scanSecretsInTags, scanSecretsInTree } from './secrets.ts';
import { hideNames } from './show.ts';

/** Why the folder cannot be searched as a whole. A part of a history says nothing about the rest. */
export function whyNotWhole(folder: string): string | undefined {
  try {
    const top = git(folder, ['rev-parse', '--show-toplevel']).trim();
    if (realpathSync(top) !== realpathSync(folder)) return 'the folder is no repository of its own';
    if (git(folder, ['rev-parse', '--is-shallow-repository']).trim() !== 'false')
      return 'the repository has only a part of its history';
    if (git(folder, ['rev-list', '--all', '--max-count=1']).trim() === '')
      return 'the repository has no commit';
    return undefined;
  } catch {
    return 'the folder is no repository that git can read';
  }
}

function refNames(repo: string, find: Lines): Finding[] {
  const names = git(repo, ['for-each-ref', '--format=%(refname)'])
    .split('\n')
    .filter((n) => n !== '');
  const at = { file: '(name of a branch or tag)' };
  return names.flatMap((name) => [
    ...scanText(name, at).map(({ rule }) => ({ rule, ...at })),
    ...scanPieces([{ content: name, at, lines: false }]),
    ...wordIn(find, name, at),
  ]);
}

const wordsInTree = (repo: string, find: Lines): Finding[] =>
  treeFiles(repo)
    .filter((f) => lstatSync(join(repo, f), { throwIfNoEntry: false })?.isFile())
    .flatMap((file) => [
      ...wordIn(find, file, { file, note: 'in the file name' }),
      ...wordsIn(find, decoded(readFileSync(join(repo, file))), { file }),
    ]);

/** Everything private that a clone of the repository would hold. */
export function searchWhole(repo: string, find: Lines): Finding[] {
  const annotations = tags(repo).flatMap((t) => t.annotations);
  return [
    ...scanSecretsInTree(repo),
    ...scanSecretsInTags(repo),
    ...applyAllow([...scanTree(repo), ...scanTags(repo)], loadAllow()),
    ...wordsInTree(repo, find),
    ...annotations.flatMap((a) => wordsInAnnotation(find, a)),
    ...refNames(repo, find),
    // A detached commit is on no branch, and a clone of this folder would still hold it.
    ...checkOutgoing(repo, ['--all', 'HEAD'], find),
  ];
}

const USAGE = 'usage: clean-check.ts <folder> [--words <file>] [--without-words]';

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { words: { type: 'string' }, 'without-words': { type: 'boolean', default: false } },
  });
  const [folder, ...more] = positionals;
  const isWithout = values['without-words'];
  if (folder === undefined || more.length > 0 || (isWithout && values.words !== undefined))
    throw new Error(USAGE);
  const why = whyNotWhole(folder);
  if (why !== undefined) throw new Error(`${why}. Nothing was searched.`);
  const list =
    values.words?.replace(/^~/, homedir()) ??
    process.env['XINU_PRIVATE_WORDS'] ??
    join(homedir(), '.config', 'xinu', 'private-words.txt');
  const find: Lines = isWithout ? () => [] : wordFinder(privateWords(list));
  const count = git(folder, ['rev-list', '--count', '--all', 'HEAD']).trim();
  report(
    'check:clean',
    hideNames(searchWhole(folder, find), (text) => find(text).length > 0),
  );
  console.log(`check:clean: ${count} commits, ${treeFiles(folder).length} files`);
  if (isWithout) console.log('check:clean: NOT SEARCHED for private words. Do that where their list is.');
}

if (isMain(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'the search failed');
    process.exitCode = 2;
  }
}
