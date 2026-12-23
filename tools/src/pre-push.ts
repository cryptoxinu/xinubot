import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type Commit, commits, git, readBlobs, versions } from './git.ts';
import { applyAllow, loadAllow, scanCommits } from './leaks.ts';
import { type Finding, formatFinding, isMain } from './lib.ts';
import { scanSecretsInCommits } from './secrets.ts';

const NOREPLY = /^([^@\s]+@users\.noreply\.github\.com|noreply@github\.com)$/i;
const NONE = /^0+$/;

/** The private words, lower case. Throws, with instructions and never a word, when there is no list. */
export function privateWords(path: string): string[] {
  const words = existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .map((l) => l.trim().toLowerCase())
        .filter((l) => l !== '' && !l.startsWith('#'))
    : [];
  if (words.length > 0) return words;
  throw new Error(
    `The private word list is missing or empty: ${path}\n` +
      'Create it with one word or phrase a line: your names, employer, addresses, host names, project names.\n' +
      'It stays on this machine. XINU_PRIVATE_WORDS can name another file.',
  );
}

function matcher(words: readonly string[]): (text: string) => boolean {
  const parts = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  return (text) => pattern.test(text);
}

function wordFindings(
  repo: string,
  revs: readonly string[],
  list: readonly Commit[],
  words: string[],
): Finding[] {
  const hit = matcher(words);
  const found: Finding[] = [];
  const inLines = (text: string, file: string, commit: string): void => {
    for (const [i, line] of text.split('\n').entries()) {
      if (hit(line)) found.push({ rule: 'private-word', file, line: i + 1, commit });
    }
  };
  const files = versions(repo, revs);
  const blobs = readBlobs(
    repo,
    files.map((v) => v.blob),
  );
  for (const v of files) {
    if (hit(v.path)) found.push({ rule: 'private-word', file: '(file name)', commit: v.commit });
    inLines(
      (blobs.get(v.blob) ?? Buffer.alloc(0)).toString('utf8'),
      hit(v.path) ? '(file)' : v.path,
      v.commit,
    );
  }
  for (const c of list) {
    inLines(c.message, '(commit message)', c.hash);
    if (hit(c.authorName) || hit(c.committerName)) {
      found.push({ rule: 'private-word', file: '(author or committer name)', commit: c.hash });
    }
  }
  return found;
}

/** Everything wrong with the commits these arguments select. */
export function checkOutgoing(repo: string, revs: readonly string[], words: string[]): Finding[] {
  const list = commits(repo, revs);
  if (list.length === 0) return [];
  return [
    ...scanSecretsInCommits(repo, revs),
    ...applyAllow(scanCommits(repo, revs), loadAllow()),
    ...wordFindings(repo, revs, list, words),
    ...list
      .filter((c) => !NOREPLY.test(c.authorEmail) || !NOREPLY.test(c.committerEmail))
      .map((c): Finding => ({ rule: 'author-address', file: '(commit)', commit: c.hash })),
  ];
}

/** The arguments that select what one pushed ref would send, given git's line for it on standard input. */
export function outgoing(repo: string, remote: string, line: string): string[] | null {
  const [, localSha = '', , remoteSha = ''] = line.split(' ');
  if (localSha === '' || NONE.test(localSha)) return null;
  const known: string[] = [];
  if (git(repo, ['remote']).split('\n').includes(remote)) known.push(`--remotes=${remote}`);
  if (!NONE.test(remoteSha)) {
    try {
      git(repo, ['cat-file', '-e', `${remoteSha}^{commit}`]);
      known.push(remoteSha);
    } catch {
      // The remote is ahead of us: every commit it is not known to have counts as outgoing.
    }
  }
  return known.length === 0 ? [localSha] : [localSha, '--not', ...known];
}

if (isMain(import.meta.url)) {
  try {
    const repo = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
    const words = privateWords(
      process.env['XINU_PRIVATE_WORDS'] ?? join(homedir(), '.config', 'xinu', 'private-words.txt'),
    );
    const found = readFileSync(0, 'utf8')
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => outgoing(repo, process.argv[2] ?? '', l))
      .filter((revs) => revs !== null)
      .flatMap((revs) => checkOutgoing(repo, revs, words));
    if (found.length > 0) {
      for (const f of found) console.error(formatFinding(f));
      console.error('Push stopped. Nothing was sent.');
      process.exitCode = 1;
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'the pre-push check failed');
    console.error('Push stopped. Nothing was sent.');
    process.exitCode = 1;
  }
}
