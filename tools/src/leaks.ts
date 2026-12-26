import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Commit, commits, git, ignoredPaths, readBlobs, tags, treeFiles, versions } from './git.ts';
import { factMatches, isDocument } from './host-facts.ts';
import { NOREPLY, binaryHit, fileHits, textMatches } from './leak-rules.ts';
import { ROOT, type Finding, isMain, report } from './lib.ts';
import { textsOfKeep } from './released/words.ts';
import { isKeep } from './released/xkeep.ts';
import { hideNames } from './show.ts';

export interface Allow {
  rule: string;
  path: string;
  reason: string;
  /** Full ids. The entry then lifts what these commits hold and nothing else, not even in the file as it is now. */
  commits?: string[];
  /**
   * The values this entry lifts, each as the digest that `node tools/src/leaks.ts --values` prints. A new value under the
   * same rule in the same file is then a finding. Without this list the entry lifts its rule for the whole file.
   */
  values?: string[];
}

/** The only rules that `tools/leak-allow.json` can lift, each for one path. */
export const ALLOWABLE = [
  ...(['email', 'home-path', 'private-host', 'private-ip', 'phone', 'account-id', 'team-id'] as const),
  ...(['personal-file', 'picture-with-text'] as const),
  ...(['host-reading', 'home-count', 'owner-words'] as const),
];

/** Trailers and addresses that commit messages may carry, by exact match of the whole line. */
export const ALLOWED_TRAILERS: readonly string[] = [
  'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>',
  'Co-authored-by: Claude Opus 5.6 <noreply@anthropic.com>',
  'Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>',
  'Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>',
  'Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>',
  'Co-authored-by: Claude Opus 4.8 <noreply@anthropic.com>',
];

/**
 * The lines that hit no rule. What a line hits depends on nothing but its text, and the versions of a file share nearly
 * all of their lines, so each is looked at once. A line with a hit is not kept: it is told at every place that has it.
 */
const harmless = new Set<string>();

/**
 * The digests of what a finding matched. They stand beside the finding and not in it, so that nothing prints them: the
 * digest of a phone number is soon guessed.
 */
const matched = new WeakMap<Finding, readonly string[]>();

export const digestOf = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 16);

function findingWith(f: Finding, values: readonly (string | Buffer)[]): Finding {
  matched.set(f, values.map(digestOf));
  return f;
}

/** Findings in a text, one for each rule and line. Never holds the text itself. */
export function scanText(text: string, at: { file: string; commit?: string }): Finding[] {
  const found: Finding[] = [];
  const lines = text.split(/\r\n|\n|\r/);
  for (const [i, line] of lines.entries()) {
    if (harmless.has(line)) continue;
    const hits = textMatches(line);
    if (hits.size === 0) harmless.add(line);
    for (const [rule, values] of hits) found.push(findingWith({ rule, line: i + 1, ...at }, values));
  }
  return found;
}

function scanFile(path: string, content: Buffer, commit?: string): Finding[] {
  const at = commit === undefined ? { file: path } : { file: path, commit };
  const found = fileHits(path).map((rule) => findingWith({ rule, ...at }, [content]));
  found.push(...scanText(path, at).map(({ rule }): Finding => ({ rule, note: 'in the file name', ...at })));
  if (isKeep(content)) {
    found.push(...scanKeep(path, content, at));
  } else if (content.includes(0)) {
    const rule = binaryHit(path, content);
    if (rule !== null) found.push(findingWith({ rule, ...at }, [content]));
  } else {
    found.push(...scanText(content.toString('utf8'), at));
  }
  return found;
}

/** What lies in a kept installation, which is a data folder of a test. No name or word in it goes by unread. */
export function scanKeep(path: string, packed: Buffer, at: { file: string; commit?: string }): Finding[] {
  const files = textsOfKeep(packed);
  if (files === null) return [{ rule: 'opaque-file', ...at }];
  return files.flatMap((f) => {
    const its = { ...at, file: `${path}!${f.path}` };
    return [...(f.isRead ? [] : [{ rule: 'opaque-file', ...its }]), ...scanText(f.text, its)];
  });
}

/** What travels with a commit or a tag beside its files. Its author must not give away an address. */
export function scanAnnotation(c: Commit): Finding[] {
  const address = [c.authorEmail, c.committerEmail].every((a) => NOREPLY.test(a));
  const names: Finding[] = scanText(`${c.authorName}\n${c.committerName}`, {
    file: `(${c.kind} names)`,
    commit: c.hash,
  }).map(({ rule, file, commit }) => ({ rule, file, ...(commit === undefined ? {} : { commit }) }));
  return [
    ...scanMessage(c),
    ...names,
    ...(address ? [] : [{ rule: 'author-address', file: `(${c.kind})`, commit: c.hash }]),
  ];
}

function scanMessage(c: Commit): Finding[] {
  const lines = c.message.split('\n').map((l) => (ALLOWED_TRAILERS.includes(l.trim()) ? '' : l));
  return scanText(lines.join('\n'), { file: `(${c.kind} message)`, commit: c.hash });
}

function ignored(repo: string, paths: readonly { path: string; commit?: string }[]): Finding[] {
  const hits = ignoredPaths(repo, [...new Set(paths.map((p) => p.path))]);
  return paths
    .filter((p) => hits.has(p.path))
    .map((p) => ({
      rule: 'ignored-path',
      file: p.path,
      ...(p.commit === undefined ? {} : { commit: p.commit }),
    }));
}

/** Facts about one real host or home in the documents as they are now. Older versions of them are not read. */
function scanDocument(path: string, text: string): Finding[] {
  return text
    .split('\n')
    .flatMap((line, i) =>
      [...factMatches(line)].map(([rule, values]) => findingWith({ rule, file: path, line: i + 1 }, values)),
    );
}

export function scanTree(repo: string): Finding[] {
  const files = treeFiles(repo).filter((f) => lstatSync(join(repo, f), { throwIfNoEntry: false })?.isFile());
  return [
    ...ignored(
      repo,
      files.map((path) => ({ path })),
    ),
    ...files.flatMap((f) => scanFile(f, readFileSync(join(repo, f)))),
    ...files.filter(isDocument).flatMap((f) => scanDocument(f, readFileSync(join(repo, f), 'utf8'))),
  ];
}

/** File versions, each a content under a name, that were read under these same rules and held nothing. */
export interface Clean {
  has: (version: string) => boolean;
  add: (versions: readonly string[]) => void;
}

export function scanCommits(repo: string, revs: readonly string[], clean?: Clean): Finding[] {
  const list = versions(repo, revs);
  const keyOf = (v: { blob: string; path: string }): string => `${v.blob} ${v.path}`;
  const unread = clean === undefined ? list : list.filter((v) => !clean.has(keyOf(v)));
  const blobs = readBlobs(
    repo,
    unread.map((v) => v.blob),
  );
  const held: string[] = [];
  const found = unread.flatMap((v) => {
    const here = scanFile(v.path, blobs.get(v.blob) ?? Buffer.alloc(0), v.commit);
    if (here.length === 0) held.push(keyOf(v));
    return here;
  });
  clean?.add(held);
  return [...ignored(repo, list), ...found, ...commits(repo, revs).flatMap(scanAnnotation)];
}

/**
 * What this check has already read on this machine, for all worktrees of one repository. A version never changes, so it
 * needs one reading for each state of the rules: their text is part of the name. CI and the push hook read everything.
 */
export function cleanIn(repo: string, rules: readonly string[] = RULES): Clean {
  const digest = createHash('sha256');
  for (const f of rules) digest.update(readFileSync(f));
  const folder = join(resolve(repo, git(repo, ['rev-parse', '--git-common-dir']).trim()), 'xinu-leaks');
  const file = join(folder, `${digest.digest('hex').slice(0, 32)}.txt`);
  const known = new Set(existsSync(file) ? readFileSync(file, 'utf8').split('\0') : []);
  return {
    has: (version) => known.has(version),
    add(versions) {
      if (versions.length === 0) return;
      mkdirSync(folder, { recursive: true });
      appendFileSync(file, `\0${versions.join('\0')}\0`);
    },
  };
}
const RULES = ['leaks.ts', 'leak-rules.ts', 'released/words.ts', 'released/xkeep.ts', 'released/zip.ts'].map(
  (f) => join(import.meta.dirname, f),
);

/** The names, messages and authors of the tags a repository has. */
export function scanTags(repo: string): Finding[] {
  return tags(repo).flatMap((t) => [
    ...scanText(t.name, { file: '(tag name)', commit: t.object }),
    ...t.annotations.flatMap(scanAnnotation),
    ...(t.commit === null ? [{ rule: 'tag-without-commit', file: '(tag)', commit: t.object }] : []),
  ]);
}

/**
 * Takes out what the allow file lifts. An entry for a rule that cannot be lifted, or for a place that is no file, is
 * itself a finding.
 */
export function applyAllow(found: readonly Finding[], allow: readonly Allow[]): Finding[] {
  const lifts = (a: Allow): boolean =>
    (ALLOWABLE as readonly string[]).includes(a.rule) &&
    a.reason.trim() !== '' &&
    /^[^(]/.test(a.path) &&
    (a.commits === undefined || (a.commits.length > 0 && a.commits.every((c) => /^[0-9a-f]{40}$/.test(c)))) &&
    (a.values === undefined || (a.values.length > 0 && a.values.every((v) => /^[0-9a-f]{16}$/.test(v))));
  const covers = (a: Allow, f: Finding): boolean =>
    a.rule === f.rule &&
    a.path === f.file &&
    (a.commits === undefined || (f.commit !== undefined && a.commits.includes(f.commit))) &&
    (a.values === undefined || matched.get(f)?.every((v) => a.values?.includes(v)) === true);
  return [
    ...found.filter((f) => !allow.some((a) => lifts(a) && covers(a, f))),
    ...allow
      .filter((a) => !lifts(a))
      .map((a): Finding => ({ rule: 'allow-entry', file: 'tools/leak-allow.json', note: a.rule })),
  ];
}

export function loadAllow(): Allow[] {
  return JSON.parse(readFileSync(join(ROOT, 'tools/leak-allow.json'), 'utf8')) as Allow[];
}

/** The digests to write into each entry of the allow file, so that it lifts what is there today and nothing new. */
export function valuesFor(found: readonly Finding[], allow: readonly Allow[]): Allow[] {
  return allow
    .filter((a) => a.commits === undefined)
    .map((a) => ({
      ...a,
      values: [
        ...new Set(
          found.filter((f) => f.rule === a.rule && f.file === a.path).flatMap((f) => matched.get(f) ?? []),
        ),
      ].sort(),
    }));
}

if (isMain(import.meta.url)) {
  const wantsValues = process.argv.includes('--values');
  const [repo = ROOT, rev = 'HEAD'] = process.argv.slice(2).filter((a) => a !== '--values');
  const clean = process.env['CI'] === undefined ? cleanIn(repo) : undefined;
  const found = [...scanTree(repo), ...scanCommits(repo, [rev], clean), ...scanTags(repo)];
  if (wantsValues) console.log(JSON.stringify(valuesFor(found, loadAllow()), null, 2));
  else report('check:leaks', hideNames(applyAllow(found, loadAllow())));
}
