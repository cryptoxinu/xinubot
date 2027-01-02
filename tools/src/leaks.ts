import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Clean, blobId, cleanIn, contentKey, isRemembering } from './clean-memory.ts';
import { type Commit, commits, ignoredPaths, readBlobs, tags, treeFiles, versions } from './git.ts';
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

export function scanTree(repo: string, clean?: Clean): Finding[] {
  const files = treeFiles(repo).filter((f) => lstatSync(join(repo, f), { throwIfNoEntry: false })?.isFile());
  const held: string[] = [];
  const scan = (path: string): Finding[] => {
    const content = readFileSync(join(repo, path));
    // A file that stands as it was committed is known from the history, and the other way round.
    const key = contentKey(blobId(content), path);
    const unlessKnown = (as: string, look: () => Finding[]): Finding[] => {
      if (clean?.has(as) === true) return [];
      const here = look();
      if (here.length === 0) held.push(as);
      return here;
    };
    return [
      ...unlessKnown(key, () => scanFile(path, content)),
      ...(isDocument(path)
        ? unlessKnown(`facts ${key}`, () => scanDocument(path, content.toString('utf8')))
        : []),
    ];
  };
  const found = files.flatMap(scan);
  clean?.add(held);
  return [
    ...ignored(
      repo,
      files.map((path) => ({ path })),
    ),
    ...found,
  ];
}

export function scanCommits(repo: string, revs: readonly string[], clean?: Clean): Finding[] {
  const list = versions(repo, revs);
  const unread = list.filter((v) => clean?.has(contentKey(v.blob, v.path)) !== true);
  const held: string[] = [];
  const found: Finding[] = [];
  for (let i = 0; i < unread.length; i += 400) {
    const chunk = unread.slice(i, i + 400);
    const blobs = readBlobs(
      repo,
      chunk.map((v) => v.blob),
    );
    for (const v of chunk) {
      const content = blobs.get(v.blob) ?? Buffer.alloc(0);
      const here = scanFile(v.path, content, v.commit);
      if (here.length === 0 && blobId(content) === v.blob) held.push(contentKey(v.blob, v.path));
      found.push(...here);
    }
  }
  clean?.add(held);
  return [...ignored(repo, list), ...found, ...commits(repo, revs).flatMap(scanAnnotation)];
}

/** Every file of ours that this check runs, and what is allowed. `tools/test/remembered` compares it with the imports. */
export const PROGRAM: readonly string[] = [
  ...['leaks.ts', 'leak-rules.ts', 'host-facts.ts', 'released/words.ts', 'released/xkeep.ts'],
  ...['released/long-values.ts', 'released/zip.ts', 'show.ts'],
  ...['git.ts', 'lib.ts', 'clean-memory.ts', 'secrets.ts', 'secret-rules.ts', 'fetch-tools.ts'],
  '../leak-allow.json',
].map((f) => join(import.meta.dirname, f));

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
  const clean = isRemembering(process.env) ? cleanIn(repo, 'leaks', PROGRAM) : undefined;
  const found = [...scanTree(repo, clean), ...scanCommits(repo, [rev], clean), ...scanTags(repo)];
  if (wantsValues) console.log(JSON.stringify(valuesFor(found, loadAllow()), null, 2));
  else report('check:leaks', hideNames(applyAllow(found, loadAllow())));
}
