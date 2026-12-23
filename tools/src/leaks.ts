import { lstatSync, readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { type Commit, commits, ignoredPaths, readBlobs, treeFiles, versions } from './git.ts';
import { ROOT, type Finding, isMain, report } from './lib.ts';

export interface Allow {
  rule: string;
  path: string;
  reason: string;
}

/** The only rules that `tools/leak-allow.json` can lift, each for one path. */
export const ALLOWABLE = ['email', 'home-path', 'private-host', 'private-ip', 'phone'] as const;

/** Trailers and addresses that commit messages may carry, by exact match of the whole line. */
export const ALLOWED_TRAILERS: readonly string[] = [
  'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>',
  'Co-authored-by: Claude Opus 5.6 <noreply@anthropic.com>',
  'Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>',
];

const PLACEHOLDER_USERS = new Set([
  'example',
  'me',
  'name',
  'owner',
  'runner',
  'shared',
  'user',
  'username',
  'you',
]);
const RESERVED_DOMAIN = /(^|\.)(example|test|invalid|localhost|example\.(com|org|net))$/i;
const NOREPLY = /^[^@\s]+@users\.noreply\.github\.com$/i;

interface ContentRule {
  id: string;
  pattern: RegExp;
  /** Says that a match is harmless. */
  spared?: (match: RegExpExecArray, line: string) => boolean;
}

const CONTENT_RULES: readonly ContentRule[] = [
  {
    id: 'home-path',
    // `/home/file` alone is a route of the daemon; a folder under `/home/<name>/` is somebody's machine.
    pattern: /(?:\/Users\/([\w.-]+)|\/home\/([\w.-]+)\/|[A-Za-z]:\\{1,2}Users\\{1,2}([\w.-]+))/g,
    spared: (m) => PLACEHOLDER_USERS.has((m[1] ?? m[2] ?? m[3] ?? '').toLowerCase()),
  },
  {
    id: 'private-host',
    pattern: /(?<![\w.@/-])(?:[a-z0-9][a-z0-9-]*\.)+(?:ts\.net|local|lan|home\.arpa)(?![\w-]|\.\w|\()/gi,
    spared: (m) => /(^|\.)example\./i.test(m[0]),
  },
  {
    id: 'private-ip',
    pattern:
      /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d.]*\d)(?:\/\d+)?/g,
    // The names of the reserved ranges themselves are public knowledge.
    spared: (m) =>
      ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16'].includes(m[0]),
  },
  { id: 'private-ip', pattern: /(?<![\w:])f[cd][0-9a-f]{2}:(?:[0-9a-f]{0,4}:){1,6}[0-9a-f]{1,4}(?![\w:])/gi },
  {
    id: 'email',
    pattern: /(?<![\w.+-])[\w.+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,}|localhost)(?![\w-])/gi,
    spared: (m) => RESERVED_DOMAIN.test(m[1] ?? '') || NOREPLY.test(m[0]),
  },
  {
    id: 'phone',
    pattern: /(?<![\w+/=.-])\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d(?:[ .-]?\d){6,12}(?![\w+/=]|[.-]\d)/g,
    spared: (m) => isReservedNumber(m[0]),
  },
  {
    id: 'phone',
    pattern: /(?<![\w+/=.-])(?:\([2-9]\d{2}\) ?|[2-9]\d{2}[ .-])[2-9]\d{2}[ .-]\d{4}(?![\w+/=]|[.-]\d)/g,
    spared: (m) => isReservedNumber(m[0]),
  },
  // Workspace, user, channel, app and message ids of a chat service: always with a digit.
  { id: 'account-id', pattern: /(?<![\w/+=-])[TUWCDGAB](?=[A-Z0-9]*\d)[A-Z0-9]{8,10}(?![\w/+=-])/g },
  // A developer team id: ten capitals and digits, with both.
  {
    id: 'team-id',
    pattern: /(?<![\w/+=-])(?=[A-Z0-9]*\d[A-Z0-9]*[A-Z]|[A-Z0-9]*[A-Z][A-Z0-9]*\d)[A-Z0-9]{10}(?![\w/+=-])/g,
    // The markers of our own protocol, such as the first bytes of a signed greeting.
    spared: (m) => /^XINU\d/.test(m[0]),
  },
  { id: 'device-id', pattern: /(?<![\w-])[0-9A-F]{8}-[0-9A-F]{16}(?![\w-])/gi },
  { id: 'device-id', pattern: /\budid\b\W{0,4}[0-9a-f]{40}\b/gi },
];

function isReservedNumber(text: string): boolean {
  const digits = text.replace(/\D/g, '');
  return /^1?\d{3}55501\d\d$/.test(digits) || /^44(2079460|7700900)\d{3}$/.test(digits);
}

/** Findings in a text, one for each rule and line. Never holds the text itself. */
export function scanText(text: string, at: { file: string; commit?: string }): Finding[] {
  const found: Finding[] = [];
  const lines = text.split(/\r\n|\n|\r/);
  for (const [i, line] of lines.entries()) {
    const hit = new Set<string>();
    for (const rule of CONTENT_RULES) {
      if (hit.has(rule.id)) continue;
      for (const m of line.matchAll(rule.pattern)) {
        if (rule.spared?.(m, line) === true) continue;
        hit.add(rule.id);
        break;
      }
    }
    for (const rule of hit) found.push({ rule, line: i + 1, ...at });
  }
  return found;
}

const FILE_RULES: readonly { id: string; matches: (path: string) => boolean }[] = [
  { id: 'database-file', matches: (p) => /\.(db|sqlite|sqlite3|db3)(-(wal|shm|journal))?$/i.test(p) },
  { id: 'log-file', matches: (p) => /\.(log|xcresult)(\.\d+|\.gz)?$/i.test(p) },
  {
    id: 'key-file',
    matches: (p) =>
      /\.(p8|p12|pfx|pem|key|keychain|keychain-db|mobileprovision|provisionprofile)$/i.test(p) ||
      (/^(id_(rsa|dsa|ecdsa|ed25519)|\.netrc|\.env(\..+)?)$/i.test(basename(p)) &&
        basename(p) !== '.env.example'),
  },
];

/** Picture and font formats of an app. Any other file that is not plain text cannot be checked, so it is refused. */
const BINARY_FORMATS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.icns', '.ico', '.webp', '.woff2', '.ttf']);

function scanFile(path: string, content: Buffer, commit?: string): Finding[] {
  const at = commit === undefined ? { file: path } : { file: path, commit };
  const found = FILE_RULES.filter((r) => r.matches(path)).map((r): Finding => ({ rule: r.id, ...at }));
  found.push(...scanText(path, at).map(({ rule }): Finding => ({ rule, note: 'in the file name', ...at })));
  if (content.includes(0)) {
    if (!BINARY_FORMATS.has(extname(path).toLowerCase())) found.push({ rule: 'opaque-file', ...at });
  } else {
    found.push(...scanText(content.toString('utf8'), at));
  }
  return found;
}

function scanMessage(c: Commit): Finding[] {
  const lines = c.message.split('\n').map((l) => (ALLOWED_TRAILERS.includes(l.trim()) ? '' : l));
  return scanText(lines.join('\n'), { file: '(commit message)', commit: c.hash });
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
    ...commits(repo, revs).flatMap(scanMessage),
  ];
}

/** Takes out what the allow file lifts. An entry for a rule that cannot be lifted is itself a finding. */
export function applyAllow(found: readonly Finding[], allow: readonly Allow[]): Finding[] {
  const lifts = (a: Allow): boolean =>
    (ALLOWABLE as readonly string[]).includes(a.rule) && a.reason.trim() !== '' && a.path !== '';
  return [
    ...found.filter((f) => !allow.some((a) => lifts(a) && a.rule === f.rule && a.path === f.file)),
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
  report('check:leaks', applyAllow([...scanTree(repo), ...scanCommits(repo, ['HEAD'])], loadAllow()));
}
