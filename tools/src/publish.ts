/**
 * Makes the tree of the clean edition from a commit: `node tools/src/publish.ts --out <folder> [--commit <id>] [--words
 * <file>]`. It writes that folder and a list beside it, `<folder>-to-read.md`, of the places that a person must read. It
 * sends nothing anywhere. `tools/src/publish/README.md` says how the result is checked.
 */
import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type Allow } from './leaks.ts';
import { type Finding, ROOT, isMain, report } from './lib.ts';
import { privateWords, wordFinder } from './private-words.ts';
import { type Phrases, withoutCodes, withoutCodesInComments } from './publish/codes.ts';
import { theyFor, theyInComments } from './publish/people.ts';
import { LANES, LEFT_OUT, MOVED, PAGES, PATHS, PEOPLE, SENTENCES, VERBATIM } from './publish/plan.ts';

export interface Edit {
  path: string;
  from: string;
  to: string;
}

export interface Source {
  path: string;
  mode: string;
  content: Buffer;
}

export interface ToRead {
  file: string;
  line?: number;
  text: string;
}

const HERE = join(import.meta.dirname, 'publish');
const readJson = <T>(name: string): T => JSON.parse(readFileSync(join(HERE, name), 'utf8')) as T;

/** The files of a commit as git holds them. What lies in the working folder plays no part. */
export function filesOf(repo: string, commit: string): Source[] {
  const git = (args: string[], input?: string): Buffer =>
    execFileSync('git', args, { cwd: repo, maxBuffer: 2 ** 30, ...(input === undefined ? {} : { input }) });
  const list = git(['ls-tree', '-r', '-z', commit])
    .toString('utf8')
    .split('\0')
    .filter((l) => l !== '');
  const entries = list.map((l) => {
    const [, mode = '', id = '', path = ''] = /^(\d+) \w+ ([0-9a-f]+)\t([^]*)$/.exec(l) ?? [];
    return { mode, id, path };
  });
  const out = git(['cat-file', '--batch'], `${entries.map((e) => e.id).join('\n')}\n`);
  let at = 0;
  return entries.map(({ mode, path }) => {
    const end = out.indexOf(10, at);
    const size = Number(out.toString('latin1', at, end).split(' ')[2]);
    const content = out.subarray(end + 1, end + 1 + size);
    at = end + size + 2;
    return { path, mode, content };
  });
}

const isText = (content: Buffer): boolean => !content.includes(0);
/** In a document every line is prose; in a program only its comments are. */
const isProse = (path: string): boolean => /\.(?:md|html)$/.test(path);

/** An allow entry for commits speaks of a history that the clean edition does not have. */
function allowFor(text: string, paths: ReadonlySet<string>): string {
  const kept = (JSON.parse(text) as Allow[]).filter((a) => a.commits === undefined && paths.has(a.path));
  return `${JSON.stringify(kept, null, 2)}\n`;
}

/** The files of the clean edition and the places a person must read. */
export function cleanEdition(
  sources: readonly Source[],
  phrases: Phrases,
  edits: readonly Edit[],
): { files: Source[]; toRead: ToRead[] } {
  const toRead: ToRead[] = [];
  const pages = sources
    .filter((s) => s.path.startsWith(PAGES))
    .map((s) => ({ ...s, path: s.path.slice(PAGES.length) }));
  const isPage = new Set(pages.map((s) => s.path));
  const taken = sources.flatMap((s) => {
    if (isPage.has(s.path)) return [];
    const parts = MOVED.filter((m) => m.from === s.path).map((m) => {
      const text = s.content.toString('utf8');
      return { ...s, path: m.to, content: Buffer.from(m.part?.(text) ?? text) };
    });
    return LEFT_OUT.some((r) => r.test(s.path)) ? parts : [s, ...parts];
  });
  for (const m of MOVED) {
    if (!taken.some((s) => s.path === m.to))
      toRead.push({ file: m.from, text: 'is gone, and the code reads it' });
  }
  const paths = new Set([...taken, ...pages].map((s) => s.path));
  const used = new Set<Edit>();
  const files = taken.map((s) => {
    // A file in an older encoding would lose its letters on the way through a string.
    if (!isText(s.content) || !isUtf8(s.content) || s.mode === '120000') return s;
    let text = s.content.toString('utf8');
    for (const e of edits.filter((x) => x.path === s.path)) {
      const at = text.split(e.from).length - 1;
      if (at !== 1) continue;
      used.add(e);
      text = text.replace(e.from, () => e.to);
    }
    if (s.path === 'tools/leak-allow.json') text = allowFor(text, paths);
    for (const [from, to] of PATHS) text = text.replaceAll(from, to);
    if (VERBATIM.test(s.path)) return { ...s, content: Buffer.from(text) };
    const plain = SENTENCES.test(s.path)
      ? withoutCodesInComments(text, phrases)
      : withoutCodes(text, phrases, isProse(s.path), LANES.test(s.path));
    toRead.push(...plain.left.map((l) => ({ file: s.path, ...l })));
    text = plain.text;
    if (PEOPLE.test(s.path)) text = isProse(s.path) ? theyFor(text) : theyInComments(text);
    return { ...s, content: Buffer.from(text) };
  });
  toRead.push(
    ...edits
      .filter((e) => !used.has(e))
      .map((e) => ({
        file: e.path,
        text: `no longer holds the words that an edit replaces: ${e.from.split('\n')[0]}`,
      })),
  );
  return { files: [...files, ...pages], toRead };
}

/** The files that an edit names and that are not there, by their paths in this repository: nobody would miss the edit. */
export function editsOfNothing(paths: readonly string[], edits: readonly Edit[]): string[] {
  const there = new Set([...paths, ...MOVED.filter((m) => paths.includes(m.from)).map((m) => m.to)]);
  return [...new Set(edits.map((e) => e.path).filter((path) => !there.has(path)))];
}

/** Words that speak of our work and not of the product. */
const OURS: readonly (readonly [string, RegExp])[] = [
  ['plan-mention', /docs\/(?:plan|build|research)\b|\bspikes\//],
  ['plan-file', /\b(?:0[1-8]-[a-z]+(?:-[a-z]+)*|CHANGES|PROGRESS|08-rulings)\.md\b/],
];

/** Links and paths in documents that lead to no file. */
function deadLinks(files: readonly Source[]): Finding[] {
  const known = new Set(files.map((f) => f.path));
  for (const f of files) for (let d = posix.dirname(f.path); d !== '.'; d = posix.dirname(d)) known.add(d);
  return files
    .filter((f) => f.path.endsWith('.md'))
    .flatMap((f) =>
      f.content
        .toString('utf8')
        .split('\n')
        .flatMap((line, i) => {
          const here = [
            ...line.matchAll(
              /\]\((?!https?:|mailto:|#)([^)#\s]+)(?:#[^)]*)?\)|\bsrc(?:set)?="(?!https?:)([^"]+)"/g,
            ),
          ]
            .map((m) =>
              posix.normalize(posix.join(posix.dirname(f.path), m[1] ?? m[2] ?? '')).replace(/\/$/, ''),
            )
            .filter((to) => !known.has(to));
          return here.map((to) => ({ rule: 'dead-link', file: f.path, line: i + 1, note: to }));
        }),
    );
}

export function findingsIn(files: readonly Source[], find: (text: string) => number[] = () => []): Finding[] {
  return [
    ...deadLinks(files),
    ...files.flatMap((f) => {
      const named = /(?:^|[/_.-])(?:L\d{2}[a-k]?|E\d{1,2}|R-\d+)(?=[/_.-]|$)/.test(f.path);
      const inName = [
        ...(named ? ['code-in-name'] : []),
        ...(find(f.path).length > 0 ? ['private-word'] : []),
      ];
      const text = f.content.toString('utf8');
      const lines = isText(f.content) ? text.split('\n') : [];
      return [
        ...inName.map((rule): Finding => ({ rule, file: f.path })),
        ...find(text).map((line): Finding => ({ rule: 'private-word', file: f.path, line })),
        ...(f.path === '.gitignore'
          ? []
          : lines.flatMap((line, i) =>
              OURS.filter(([, r]) => r.test(line)).map(([rule]): Finding => ({
                rule,
                file: f.path,
                line: i + 1,
              })),
            )),
      ];
    }),
  ];
}

function write(out: string, files: readonly Source[]): void {
  for (const f of files) {
    const at = join(out, f.path);
    mkdirSync(dirname(at), { recursive: true });
    if (f.mode === '120000') symlinkSync(f.content.toString('utf8'), at);
    else writeFileSync(at, f.content);
    if (f.mode === '100755') chmodSync(at, 0o755);
  }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, commit: { type: 'string' }, words: { type: 'string' } },
  });
  if (values.out === undefined)
    throw new Error('usage: publish.ts --out <folder> [--commit <id>] [--words <file>]');
  const out = resolve(values.out);
  if (!relative(ROOT, out).startsWith('..')) throw new Error('the folder has to be outside the repository');
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error('the folder is not empty');
  const sources = filesOf(ROOT, values.commit ?? 'HEAD');
  const { files, toRead } = cleanEdition(
    sources,
    readJson<Phrases>('phrases.json'),
    readJson<Edit[]>('edits.json'),
  );
  write(out, files);
  const where = (r: ToRead): string => (r.line === undefined ? r.file : `${r.file}:${r.line}`);
  writeFileSync(
    `${out}-to-read.md`,
    `# Places that a person must read\n\n${toRead.map((r) => `- \`${where(r)}\` ${r.text}`).join('\n')}\n`,
  );
  console.log(`publish: ${files.length} files, ${toRead.length} places to read`);
  const list = values.words?.replace(/^~/, homedir());
  report('publish', findingsIn(files, list === undefined ? undefined : wordFinder(privateWords(list))));
}
