import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Commit, commits, ignoredPaths, readBlobs, tags, treeFiles, versions } from './git.ts';
import { NOREPLY, binaryHit, fileHits, textHits } from './leak-rules.ts';
import { ROOT, type Finding, isMain, report } from './lib.ts';
import { hideNames } from './show.ts';

export interface Allow {
  rule: string;
  path: string;
  reason: string;
  /** Full ids. The entry then lifts what these commits hold and nothing else, not even in the file as it is now. */
  commits?: string[];
}

/** The only rules that `tools/leak-allow.json` can lift, each for one path. */
export const ALLOWABLE = [
  ...(['email', 'home-path', 'private-host', 'private-ip', 'phone', 'account-id', 'team-id'] as const),
  ...(['personal-file', 'picture-with-text'] as const),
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

/** Findings in a text, one for each rule and line. Never holds the text itself. */
export function scanText(text: string, at: { file: string; commit?: string }): Finding[] {
  const found: Finding[] = [];
  const lines = text.split(/\r\n|\n|\r/);
  for (const [i, line] of lines.entries()) {
    for (const rule of textHits(line)) found.push({ rule, line: i + 1, ...at });
  }
  return found;
}

function scanFile(path: string, content: Buffer, commit?: string): Finding[] {
  const at = commit === undefined ? { file: path } : { file: path, commit };
  const found = fileHits(path).map((rule): Finding => ({ rule, ...at }));
  found.push(...scanText(path, at).map(({ rule }): Finding => ({ rule, note: 'in the file name', ...at })));
  if (content.includes(0)) {
    const rule = binaryHit(path, content);
    if (rule !== null) found.push({ rule, ...at });
  } else {
    found.push(...scanText(content.toString('utf8'), at));
  }
  return found;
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

export function scanTree(repo: string): Finding[] {
  const files = treeFiles(repo).filter((f) => lstatSync(join(repo, f), { throwIfNoEntry: false })?.isFile());
  return [
    ...ignored(
      repo,
      files.map((path) => ({ path })),
    ),
    ...files.flatMap((f) => scanFile(f, readFileSync(join(repo, f)))),
  ];
}

export function scanCommits(repo: string, revs: readonly string[]): Finding[] {
  const list = versions(repo, revs);
  const blobs = readBlobs(
    repo,
    list.map((v) => v.blob),
  );
  return [
    ...ignored(repo, list),
    ...list.flatMap((v) => scanFile(v.path, blobs.get(v.blob) ?? Buffer.alloc(0), v.commit)),
    ...commits(repo, revs).flatMap(scanAnnotation),
  ];
}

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
    (a.commits === undefined || (a.commits.length > 0 && a.commits.every((c) => /^[0-9a-f]{40}$/.test(c))));
  const covers = (a: Allow, f: Finding): boolean =>
    a.rule === f.rule &&
    a.path === f.file &&
    (a.commits === undefined || (f.commit !== undefined && a.commits.includes(f.commit)));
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

if (isMain(import.meta.url)) {
  const repo = process.argv[2] ?? ROOT;
  const found = [...scanTree(repo), ...scanCommits(repo, ['HEAD']), ...scanTags(repo)];
  report('check:leaks', hideNames(applyAllow(found, loadAllow())));
}
