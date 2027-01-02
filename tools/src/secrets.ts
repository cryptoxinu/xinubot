import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { type Clean, blobId, cleanIn, contentKey, isRemembering } from './clean-memory.ts';
import { toolPath } from './fetch-tools.ts';
import { type Commit, commits, readBlobs, tags, treeFiles, versions } from './git.ts';
import { ROOT, type Finding, isMain, report } from './lib.ts';
import { textsOfKeep } from './released/words.ts';
import { isKeep } from './released/xkeep.ts';
import { scannerConfig } from './secret-rules.ts';
import { hideNames } from './show.ts';

interface GitleaksFinding {
  RuleID: string;
  File: string;
  StartLine: number;
  StartColumn: number;
  EndColumn: number;
}

/** A text to scan and what to say about a find in it. */
export interface Piece {
  content: Buffer | string;
  at: Omit<Finding, 'rule' | 'line'>;
  /** Findings name the line. Not wanted where `content` was put together here. */
  lines?: boolean;
  /** For made-up data alone: findings say what stands there, with each long word as its shape and not as it is. */
  isMadeUp?: boolean;
  /** Under this a memory knows it. Pieces of one content share it. */
  key?: string;
}

/** Some of the scanner's rules look at the kind of a file. Every other name goes in as plain text. */
const KEPT = new Set([
  '.yaml',
  '.yml',
  '.tf',
  '.hcl',
  '.config',
  '.json',
  '.ts',
  '.js',
  '.swift',
  '.sh',
  '.toml',
]);

/** The place of a find and the 40 signs before it. Whatever could be a value has `a` for each letter and `0` for each digit. */
function shapeOf(content: Buffer | string, f: GitleaksFinding): string {
  const line = Buffer.from(content).toString('latin1').split('\n')[f.StartLine - 1] ?? '';
  return line
    .slice(Math.max(0, f.StartColumn - 40), f.EndColumn + 1)
    .replaceAll(/[\w+/.-]{8,}/g, (word) => word.replaceAll(/[A-Za-z]/g, 'a').replaceAll(/\d/g, '0'))
    .replaceAll(/[^ -~]/g, '?');
}

/**
 * Scans copies under names of our own. So nothing in a repository can weaken the scan: no attribute, setting, ignore
 * file or path that the scanner skips by itself, such as a lock file or a picture. The scanner redacts, and of its
 * report only the rule and the place are used.
 */
export function scanPieces(all: readonly Piece[], clean?: Clean): Finding[] {
  const pieces = all.filter((p) => p.key === undefined || clean?.has(p.key) !== true);
  if (pieces.length === 0) return [];
  const dir = mkdtempSync(join(tmpdir(), 'xinu-secrets-'));
  const copies = mkdtempSync(join(tmpdir(), 'xinu-secrets-in-'));
  try {
    for (const [i, { content, at }] of pieces.entries()) {
      const kind = extname(at.file).toLowerCase();
      writeFileSync(join(copies, `${i}${KEPT.has(kind) ? kind : '.txt'}`), content);
    }
    const out = join(dir, 'report.json');
    const config = join(dir, 'config.toml');
    writeFileSync(config, scannerConfig());
    const run = spawnSync(
      toolPath('gitleaks'),
      [
        ...['dir', '.', '--config', config, '--gitleaks-ignore-path', dir, '--ignore-gitleaks-allow'],
        ...['--redact=100', '--no-banner', '--log-level', 'error', '--max-decode-depth', '5'],
        ...['--report-format', 'json', '--report-path', out, '--exit-code', '3'],
      ],
      { cwd: copies, encoding: 'utf8' },
    );
    if (run.status !== 0 && run.status !== 3) throw new Error(`the secret scanner failed with ${run.status}`);
    const found = (JSON.parse(readFileSync(out, 'utf8')) as GitleaksFinding[] | null) ?? [];
    const said = new Map<string, Finding>();
    const hit = new Set<string | undefined>();
    for (const f of found) {
      const piece = pieces[Number(basename(f.File).split('.')[0])];
      if (piece === undefined) throw new Error('the secret scanner named an unknown file');
      const line = piece.lines === false ? {} : { line: f.StartLine };
      const note = piece.isMadeUp === true ? { note: shapeOf(piece.content, f) } : {};
      const finding: Finding = { rule: f.RuleID, ...piece.at, ...line, ...note };
      said.set(JSON.stringify(finding), finding);
      hit.add(piece.key);
    }
    clean?.add([...new Set(pieces.flatMap((p) => (p.key === undefined || hit.has(p.key) ? [] : [p.key])))]);
    return [...said.values()].sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(copies, { recursive: true, force: true });
  }
}

/**
 * A file as the scanner can read it: a kept installation goes in file by file. Its key comes from what was read, not from
 * what git was asked for, so a content that git could not give is never taken for read.
 */
function filePieces(content: Buffer, at: Piece['at']): Piece[] {
  const key = contentKey(blobId(content), at.file);
  const inside = isKeep(content) ? textsOfKeep(content) : null;
  if (inside === null) return [{ content, at, key }];
  return inside.map((f) => ({
    ...{ content: f.text, at: { ...at, file: `${at.file}!${f.path}` }, lines: false },
    key,
  }));
}

/** The names that travel with a commit or a tag. */
const people = (c: Commit): string =>
  [c.authorName, c.authorEmail, c.committerName, c.committerEmail].join('\n');

export const messagePieces = (list: readonly Commit[]): Piece[] =>
  list.flatMap((c) => [
    { content: c.message, at: { file: `(${c.kind} message)`, commit: c.hash }, key: `message ${c.hash}` },
    {
      ...{ content: people(c), at: { file: `(${c.kind} names)`, commit: c.hash }, lines: false },
      key: `names ${c.hash}`,
    },
  ]);

/** A file name is scanned with the names of its folders, one a line. */
const namePiece = (path: string, commit?: string): Piece => ({
  content: path.replaceAll('/', '\n'),
  at: { file: path, note: 'in the file name', ...(commit === undefined ? {} : { commit }) },
  lines: false,
  key: `path ${path}`,
});

/** A find in a published file version that somebody read and found to be no secret. */
export interface Harmless {
  /** The full id of the content. So an entry lifts nothing in any other version, nor in the file as it is now. */
  blob: string;
  rule: string;
  reason: string;
}

/** For commits that must keep their id. In a file that can still change, change the file. */
export const HARMLESS: readonly Harmless[] = [
  {
    blob: '684beaf575300d062a517bdcc0ae1f93445e237f',
    rule: 'generic-api-key',
    reason: 'send-keys-v1.json: digests of made-up targets under a made-up key, in a field named targetKey',
  },
  {
    blob: '751437a991fdca5f75e939417094dc2c87b880b1',
    rule: 'generic-api-key',
    reason: 'signing-v1.json: the SHA-256 of the word "form", in a field named formKey',
  },
];

/** Scans every file version, name and message of these commits, merges included. */
export function scanSecretsInCommits(
  repo: string,
  revs: readonly string[],
  harmless: readonly Harmless[] = HARMLESS,
  clean?: Clean,
): Finding[] {
  const list = versions(repo, revs);
  // One finding for each content; under a second name it is the same secret.
  const first = new Map(list.toReversed().map((v) => [v.blob, v]));
  const unread = [...first.values()].filter((v) => clean?.has(contentKey(v.blob, v.path)) !== true);
  const blobs = readBlobs(
    repo,
    unread.map((v) => v.blob),
  );
  const names = new Map(list.toReversed().map((v) => [v.path, v]));
  const lifted = new Set(
    harmless.flatMap(({ blob, rule }) => {
      const v = first.get(blob);
      return v === undefined ? [] : [JSON.stringify([rule, v.path, v.commit])];
    }),
  );
  const pieces = [
    ...unread.flatMap((v) =>
      filePieces(blobs.get(v.blob) ?? Buffer.alloc(0), { file: v.path, commit: v.commit }),
    ),
    ...[...names.values()].map((v) => namePiece(v.path, v.commit)),
    ...messagePieces(commits(repo, revs)),
  ];
  return scanPieces(pieces, clean).filter(
    (f) => f.note !== undefined || !lifted.has(JSON.stringify([f.rule, f.file, f.commit])),
  );
}

export function scanSecretsInTree(repo: string, clean?: Clean): Finding[] {
  const files = treeFiles(repo).filter((f) => lstatSync(join(repo, f), { throwIfNoEntry: false })?.isFile());
  const pieces = [
    ...files.flatMap((f) => {
      const content = readFileSync(join(repo, f));
      return clean?.has(contentKey(blobId(content), f)) === true ? [] : filePieces(content, { file: f });
    }),
    ...files.map((f) => namePiece(f)),
  ];
  return scanPieces(pieces, clean);
}

/** The names and messages of the tags a repository has. */
export function scanSecretsInTags(repo: string): Finding[] {
  const list = tags(repo);
  return scanPieces([
    ...list.map((t) => ({ content: t.name, at: { file: '(tag name)', commit: t.object }, lines: false })),
    ...messagePieces(list.flatMap((t) => t.annotations)),
  ]);
}

/** Every file of ours that this check runs, and the scanner itself. */
export const PROGRAM: readonly string[] = [
  ...[
    'secrets.ts',
    'secret-rules.ts',
    'released/long-values.ts',
    'released/words.ts',
    'released/xkeep.ts',
    'released/zip.ts',
    'show.ts',
  ],
  ...['leak-rules.ts', 'git.ts', 'lib.ts', 'clean-memory.ts', 'fetch-tools.ts'],
].map((f) => join(import.meta.dirname, f));

if (isMain(import.meta.url)) {
  const repo = process.argv[2] ?? ROOT;
  const clean = isRemembering(process.env)
    ? cleanIn(repo, 'secrets', [...PROGRAM, toolPath('gitleaks')])
    : undefined;
  const found = [
    ...scanSecretsInCommits(repo, ['HEAD'], HARMLESS, clean),
    ...scanSecretsInTree(repo, clean),
    ...scanSecretsInTags(repo),
  ];
  report('check:secrets', hideNames(found));
}
