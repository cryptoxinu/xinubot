import { statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { folded, isHome } from '../paths/sensitive.ts';
import { formulasReachOut, gainsFormula } from './formulas.ts';
import { gainsLoads } from './note-loads.ts';

/** A document that is read by people, and that nothing on the Mac runs or takes as instructions. */
const DOCUMENTS = new Set(['.txt', '.md', '.csv', '.tsv']);
const TABLES = new Set(['.csv', '.tsv']);
export const isTableAt = (path: string): boolean => TABLES.has(extname(folded(path)));
/**
 * Kinds that count for a new file alone, which replaces nothing and goes again with Undo: no program runs or obeys them. A
 * page made after reading others loads nothing (`outward.ts`), and data that is settings is known by its name and place.
 */
const NEW = new Set(['.log', '.srt', '.vtt', '.bib', '.html', '.htm', '.json', '.jsonl', '.ndjson']);
/** Data by its ending, settings by its name. */
export const SETTINGS =
  /^(?:package|package-lock|composer|deno|manifest|mcp|settings|config|launch|tasks|extensions|devcontainer|firebase|vercel|nest-cli|angular|project|global|hooks|plugin|nx|turbo|keybindings|wrangler|[jt]sconfig|.*[-_.](?:config|settings|rc|manifest|schema))(?:\..*)?\.jsonl?$/;

/** The name of a file or folder that an agent takes its orders from, also with a word in it, as `CLAUDE.local.md`. */
export const ORDERS =
  /^(?:agents?|claude|codex|copilot-instructions|conventions|crush|gemini|heartbeat|memory|qwen|skills?|soul|warp)(?:\..*)?$|\.(?:agent|chatmode|instructions|mode|prompt|rules?)$/;
export const ORDER_FOLDERS =
  /^(?:agents?|chatmodes|claude|codex|commands|gemini|hooks|instructions|plugins|prompts|qwen|rules|skills?|steering)$/;
/** Text files whose lines a build runs, or whose lines name what is installed. So are those in a folder of that name. */
const BUILD_WORD = 'requirements?|reqs?|constraints?|packages?|dependencies|deps';
const RUN_BY_A_BUILD = new RegExp(
  `^(?:cmakelists|conanfile|meson[_.]options|entry_points|top_level|requires|(?:.*[-_.])?(?:${BUILD_WORD})\\d*(?:[-_.].*)?)$`,
);
/** A folder that the system or a program takes for one thing, or where installed code lies. */
const PACKAGES =
  /\.(?:action|app|appex|bundle|component|dist-info|egg|egg-info|framework|kext|mdimporter|mpkg|pkg|playground|plugin|prefpane|qlgenerator|rtfd|saver|scptd|service|shortcut|swiftpm|systemextension|textbundle|workflow|xcassets|xcodeproj|xcworkspace|xpc)$/;
const INSTALLED = new Set([
  'node_modules',
  'bower_components',
  'site-packages',
  'dist-packages',
  '__pypackages__',
]);

/** With one of these in it, a folder is built, and any text in it may be read by the build. */
export const BUILDS = [
  ...['pyproject.toml', 'setup.py', 'setup.cfg', 'Pipfile', 'tox.ini', 'noxfile.py', 'environment.yml'],
  ...[
    'CMakeLists.txt',
    'Makefile',
    'makefile',
    'GNUmakefile',
    'meson.build',
    'conanfile.py',
    'conanfile.txt',
  ],
  ...['package.json', 'Cargo.toml', 'go.mod', 'Gemfile', 'Package.swift', 'build.gradle', 'build.gradle.kts'],
  ...['pom.xml', 'Dockerfile', 'Justfile', 'justfile', 'Taskfile.yml', 'Rakefile', 'BUILD', 'BUILD.bazel'],
];
/**
 * Whether something is built from this folder, or from one above it, also above the one that the owner opened. The home
 * folder counts for what lies in it and for nothing deeper: programs leave their files there.
 */
export function isBesideBuild(real: string): boolean {
  for (let at = dirname(real); ; at = dirname(at)) {
    if (BUILDS.some((name) => isFile(join(at, name)))) return true;
    if (at === dirname(at) || isHome(dirname(at))) return false;
  }
}

/** On a disk where case makes no difference, a folder `build` answers to the name `BUILD`. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A table of a stranger above this size is asked about, whatever it holds. */
const MAX_TABLE = 1_000_000;

export interface Written {
  /** The real path. */
  path: string;
  /** What stands there now, or null for a new file. */
  before: { data: Uint8Array; isExecutable: boolean } | null;
  next: Uint8Array;
  /** Whether anything in this context was written by others. */
  untrusted: boolean;
  /** `isBesideBuild` of its folder. */
  besideBuild?: boolean;
}

/**
 * Whether an earlier version is kept of this file, so that the change needs no question (R-155). What is started later,
 * or read later as an instruction, would do its harm before anybody takes the change back.
 */
export function isPlainDocument(w: Written): boolean {
  const { before, untrusted, besideBuild = false } = w;
  const whole = folded(w.path);
  const name = basename(whole);
  const kind = extname(name);
  const isJson = kind.startsWith('.json') || kind === '.ndjson';
  const isNew = before === null;
  const isKind = DOCUMENTS.has(kind) || (isNew && NEW.has(kind));
  if (!isKind || !isPlainPlace(whole, kind)) return false;
  if (isJson && (besideBuild || SETTINGS.test(name))) return false;
  if (kind === '.txt' && besideBuild && untrusted && !isNew) return false;
  if (before?.isExecutable === true) return false;
  const [was, is] = [textOf(before?.data), textOf(w.next)];
  if (was.startsWith('#!') || is.startsWith('#!')) return false;
  if (!untrusted) return true;
  if (TABLES.has(kind) && isNew) return !formulasReachOut(is);
  if (TABLES.has(kind))
    return Math.max(before?.data.length ?? 0, w.next.length) <= MAX_TABLE && !gainsFormula(was, is);
  return kind !== '.md' || !gainsLoads(was, is);
}

/** Whether no part of the path says that a program or an agent takes what lies there as its own. `whole` is folded. */
export function isPlainPlace(whole: string, kind: string): boolean {
  const folders = whole.split('/').slice(1, -1);
  const stem = basename(whole, kind);
  if (stem.startsWith('.') || folders.some((f) => f.startsWith('.') || PACKAGES.test(f) || INSTALLED.has(f)))
    return false;
  if (ORDERS.test(stem) || folders.some((f) => ORDER_FOLDERS.test(f))) return false;
  return kind !== '.txt' || ![stem, ...folders].some((part) => RUN_BY_A_BUILD.test(part));
}

/** The decoder drops the mark of the byte order, which would hide what the file begins with. */
const textOf = (data: Uint8Array | undefined): string => new TextDecoder().decode(data);
