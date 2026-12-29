import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type Commit, annotated, commits, git, readBlobs, versions } from './git.ts';
import { applyAllow, loadAllow, scanAnnotation, scanCommits, scanText } from './leaks.ts';
import { type Finding, formatFinding, isMain } from './lib.ts';
import { privateWords, wordFinder } from './private-words.ts';
import { messagePieces, scanPieces, scanSecretsInCommits } from './secrets.ts';
import { hideNames } from './show.ts';

const NONE = /^0+$/;

export type Lines = (text: string) => number[];

export const wordsIn = (find: Lines, text: string, at: Omit<Finding, 'rule' | 'line'>): Finding[] =>
  find(text).map((line) => ({ rule: 'private-word', ...at, line }));
/** The same where a line number says nothing. */
export const wordIn = (find: Lines, text: string, at: Omit<Finding, 'rule' | 'line'>): Finding[] =>
  find(text).length > 0 ? [{ rule: 'private-word', ...at }] : [];

/** Text in another encoding than UTF-8 is read as Latin-1, so that its accents are seen. */
export function decoded(content: Buffer): string {
  const text = content.toString('utf8');
  return text.includes('\uFFFD') ? content.toString('latin1') : text;
}

export const wordsInAnnotation = (find: Lines, c: Commit): Finding[] => [
  ...wordsIn(find, c.message, { file: `(${c.kind} message)`, commit: c.hash }),
  // The names one by one, so that two of them never read as one phrase.
  ...wordIn((t) => t.split('\n').flatMap(find), [c.authorName, c.committerName].join('\n'), {
    file: c.kind === 'tag' ? '(tagger name)' : '(author or committer name)',
    commit: c.hash,
  }),
  ...wordIn((t) => t.split('\n').flatMap(find), [c.authorEmail, c.committerEmail].join('\n'), {
    file: `(${c.kind} address)`,
    commit: c.hash,
  }),
];

function wordFindings(
  repo: string,
  revs: readonly string[],
  list: readonly Commit[],
  find: Lines,
): Finding[] {
  const files = versions(repo, revs);
  const blobs = readBlobs(
    repo,
    files.map((v) => v.blob),
  );
  return [
    ...files.flatMap((v) => [
      ...wordIn(find, v.path, { file: v.path, commit: v.commit, note: 'in the file name' }),
      ...wordsIn(find, decoded(blobs.get(v.blob) ?? Buffer.alloc(0)), { file: v.path, commit: v.commit }),
    ]),
    ...list.flatMap((c) => wordsInAnnotation(find, c)),
  ];
}

/** Everything wrong with the commits these arguments select. */
export function checkOutgoing(repo: string, revs: readonly string[], find: Lines): Finding[] {
  const list = commits(repo, revs);
  if (list.length === 0) return [];
  return [
    ...scanSecretsInCommits(repo, revs),
    ...applyAllow(scanCommits(repo, revs), loadAllow()),
    ...wordFindings(repo, revs, list, find),
  ];
}

/** The commits that a remote has and we know. Asked of the address itself: a name can point somewhere new. */
export function knownTo(repo: string, address: string): string[] {
  const theirs = git(repo, ['ls-remote', address])
    .split('\n')
    .map((l) => l.split('\t')[0] ?? '')
    .filter((sha) => sha !== '');
  if (theirs.length === 0) return [];
  // Tags lead to their commit; what we do not have cannot help.
  return git(
    repo,
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
    [...new Set(theirs)].join('\n') + '\n',
  )
    .split('\n')
    .filter((l) => l.endsWith(' commit'))
    .map((l) => l.split(' ')[0] ?? '');
}

/** Checks one ref that git is about to send: its name, the tags on it, and the commits the remote lacks. */
export function checkRef(repo: string, line: string, known: readonly string[], find: Lines): Finding[] {
  const [, local = '', remoteRef = ''] = line.split(' ');
  if (local === '' || NONE.test(local)) return [];
  const { annotations, commit } = annotated(repo, local);
  const name = { file: '(name of the branch or tag)' };
  return [
    ...scanText(remoteRef, name).map(({ rule }) => ({ rule, ...name })),
    ...wordIn(find, remoteRef, name),
    ...scanPieces([{ content: remoteRef, at: name, lines: false }, ...messagePieces(annotations)]),
    ...annotations.flatMap((a) => [...scanAnnotation(a), ...wordsInAnnotation(find, a)]),
    ...(commit === null
      ? [{ rule: 'tag-without-commit', ...name }]
      : checkOutgoing(repo, known.length === 0 ? [commit] : [commit, '--not', ...known], find)),
  ];
}

if (isMain(import.meta.url)) {
  try {
    const repo = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
    const find = wordFinder(
      privateWords(
        process.env['XINU_PRIVATE_WORDS'] ?? join(homedir(), '.config', 'xinu', 'private-words.txt'),
      ),
    );
    const address = process.argv[3] ?? process.argv[2];
    if (address === undefined) throw new Error('git did not say where the push goes');
    const known = knownTo(repo, address);
    const found = readFileSync(0, 'utf8')
      .split('\n')
      .filter((l) => l.trim() !== '')
      .flatMap((l) => checkRef(repo, l, known, find));
    if (found.length > 0) {
      const shown = hideNames(found, (text) => find(text).length > 0).map(formatFinding);
      for (const line of new Set(shown)) console.error(line);
      console.error('Push stopped. Nothing was sent.');
      process.exitCode = 1;
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'the pre-push check failed');
    console.error('Push stopped. Nothing was sent.');
    process.exitCode = 1;
  }
}
