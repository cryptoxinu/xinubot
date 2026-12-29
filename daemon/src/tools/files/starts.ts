import { lstatSync, readdirSync } from 'node:fs';
import { basename, dirname, extname } from 'node:path';
import { folded } from '../paths/sensitive.ts';
import {
  BUILDS,
  ORDERS,
  ORDER_FOLDERS,
  SETTINGS,
  type Written,
  isPlainDocument,
  isPlainPlace,
} from './plain-document.ts';

/**
 * What a file does once it stands there (R-535). `itself`: something starts it, or takes orders from it, without the owner
 * asking for that. `later`: somebody has to run it, as a script or a Makefile. Undefined: a document that is only read.
 */
export type Starts = 'itself' | 'later';
export function strictest(all: Iterable<Starts | undefined>): Starts | undefined {
  const found = new Set(all);
  return found.has('itself') ? 'itself' : found.has('later') ? 'later' : undefined;
}

/** Folders whose files git, an editor, an agent or macOS takes up by itself. */
const STARTING_FOLDERS = new Set([
  ...['.git', '.githooks', '.git-hooks', '.husky', '.hg', '.jj', '.lefthook'],
  ...[
    '.vscode',
    '.vscode-insiders',
    '.idea',
    '.fleet',
    '.zed',
    '.cursor',
    '.nova',
    '.devcontainer',
    '.obsidian',
  ],
  ...['.claude', '.codex', '.gemini', '.agents', '.windsurf', '.kiro'],
  ...['launchagents', 'launchdaemons', 'startupitems', 'loginitems', 'login items', 'cron.d'],
  ...['folder actions', 'folder action scripts', 'application scripts'],
]);
/** Things that macOS opens as one, and that run or are taken in when it does. */
const BUNDLES =
  /\.(?:action|app|appex|bundle|kext|mdimporter|plugin|prefpane|qlgenerator|saver|service|shortcut|systemextension|workflow|xpc)$/;
/** A double-click runs these, or a program takes them up when it starts. */
const STARTING_KINDS = new Set([
  ...['.command', '.tool', '.terminal', '.pkg', '.mpkg', '.mobileconfig', '.inetloc', '.fileloc'],
  ...['.code-workspace', '.pth'],
]);
/** What shells, editors, debuggers and Python read when they start, by its name. */
const STARTING_NAMES =
  /^(?:\.(?:z(?:shrc|shenv|profile|login|logout)|bash(?:rc|_profile|_login|_logout|_aliases)|profile|login|logout|cshrc|tcshrc|kshrc|inputrc|envrc|exrc|n?vimrc|gvimrc|nvim\.lua|emacs|dir-locals\.el|lldbinit|gdbinit|screenrc|tmux\.conf|gitconfig|mcp\.json|cursorrules|pre-commit-config\.ya?ml|overcommit\.yml|lefthook\.ya?ml)|lefthook\.ya?ml|crontab|(?:site|user)customize\.py)$/;
/** The names under which git looks for a hook, wherever its folder of hooks is. */
const GIT_HOOKS =
  /^(?:(?:pre|post)-(?:applypatch|commit|merge-commit|merge|rebase|checkout|push|receive|update|rewrite|auto-gc|index-change)|applypatch-msg|commit-msg|prepare-commit-msg|proc-receive|push-to-checkout|reference-transaction|sendemail-validate|fsmonitor-watchman)$/;

/** What makes a folder with such a name a package: what macOS looks for in it, or a program of the same name. */
const IN_A_PACKAGE = ['contents', 'info.plist', 'wrapper'];

/** Where a path can be looked at on the disk. Something that is about to be moved still stands at its old place. */
type OnDisk = (path: string) => string;
const AS_IT_IS: OnDisk = (path) => path;

/** Whether this place alone makes a file start by itself. */
export function startsItself(real: string, onDisk: OnDisk = AS_IT_IS): boolean {
  const parts = folded(real).split('/').slice(1);
  const name = parts.at(-1) ?? '';
  const upTo = (n: number): string =>
    real
      .split('/')
      .slice(0, n + 2)
      .join('/');
  return (
    parts.some(
      (part, n) =>
        STARTING_FOLDERS.has(part) || (BUNDLES.test(part) && isPackage(part, parts[n + 1], onDisk(upTo(n)))),
    ) ||
    STARTING_KINDS.has(extname(name)) ||
    STARTING_NAMES.test(name) ||
    GIT_HOOKS.test(name)
  );
}
/** A project may have a folder `shop.app`, too. `next`: what the path names in it. A file of such a kind counts always. */
function isPackage(name: string, next: string | undefined, folder: string): boolean {
  const own = [...IN_A_PACKAGE, basename(name, extname(name))];
  if (next !== undefined && own.includes(next)) return true;
  if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) return next === undefined;
  return readdirSync(folder).some((inside) => own.includes(folded(inside)));
}

/** What a service runs once it is pushed, with the rights of the project. */
const PIPELINES =
  /\/(?:\.(?:github|gitea|forgejo)\/(?:workflows|actions)|\.(?:circleci|buildkite|woodpecker|teamcity|semaphore|gitlab\/ci|azure-pipelines|azuredevops))\/|\/(?:\.(?:gitlab-ci|travis|drone|woodpecker|cirrus|appveyor)|appveyor|azure-pipelines|bitbucket-pipelines|buildspec|cloudbuild|codemagic|wercker)\.(?:ya?ml|json)$|\/jenkinsfile(?:\.[^/]*)?$/;
const isPipeline = (path: string): boolean => PIPELINES.test(folded(path));

/** Kinds that a program shows, and that hold nothing it would run. Those with macros have other endings. */
const SHOWN = new Set([
  ...[
    '.pdf',
    '.docx',
    '.xlsx',
    '.pptx',
    '.pages',
    '.numbers',
    '.key',
    '.odt',
    '.ods',
    '.odp',
    '.rtf',
    '.epub',
  ],
  ...['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.tif', '.tiff', '.bmp', '.ics', '.vcf'],
  ...['.mp3', '.m4a', '.wav', '.aac', '.ogg', '.flac', '.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'],
  // What a page loads is taken out of it once a stranger had a word in it, and its scripts reach nobody.
  ...['.html', '.htm', '.log', '.srt', '.vtt', '.bib'],
]);

/** Of a file that is written. It does not depend on who had a word in it, so that the answer stays the same. */
export function startsOf(w: Omit<Written, 'untrusted'> & { isExecutable?: boolean }): Starts | undefined {
  if (startsItself(w.path)) return 'itself';
  if (w.isExecutable === true || w.before?.isExecutable === true) return 'later';
  if (isPlainDocument({ ...w, untrusted: true })) return undefined;
  const whole = folded(w.path);
  const kind = extname(basename(whole));
  return SHOWN.has(kind) && isPlainPlace(whole, kind) ? undefined : 'later';
}

export interface Moved {
  /** What is moved, before and after. */
  from: string;
  to: string;
  /** Of a file in a folder that is moved: its path in there. */
  inside?: string;
}

/**
 * Of a file that gets another place: only what the new one makes of it counts, for what it was it stays. In a place that
 * starts things it is free only where it was in the very same one before: in the same folder, and of the same kind.
 */
export function startsAfterMove({ from, to, inside = '' }: Moved): Starts | undefined {
  const own = inside === '' ? '' : `/${inside}`;
  const onDisk: OnDisk = (path) =>
    path === to || path.startsWith(`${to}/`) ? from + path.slice(to.length) : path;
  if (startsItself(to + own, onDisk)) {
    // A project takes its own `.git` along.
    const isItsOwn = own !== '' && startsItself(own, (path) => from + path) && !startsItself(to, onDisk);
    return isItsOwn || isSamePlace(from, to) ? undefined : 'itself';
  }
  const isRead = (path: string): boolean =>
    startsOf({ path, before: null, next: new Uint8Array() }) === undefined;
  if (isRead(to + own)) return undefined;
  if (isPipeline(to + own) && !isPipeline(own) && !(isPipeline(from) && isSamePlace(from, to)))
    return 'later';
  const was = marksOf(from + own);
  return isRead(from + own) || [...marksOf(to + own)].some((mark) => !was.has(mark)) ? 'later' : undefined;
}
const isSamePlace = (from: string, to: string): boolean =>
  dirname(from) === dirname(to) && kindOf(from) === kindOf(to);

/** Files that are packed into one and only unpacked or read, never run. A `.jar` or an `.xpi` is another thing. */
const ARCHIVES = new Set([
  ...['.zip', '.rar', '.7z', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.zst'],
  ...['.cbz', '.cbr', '.cb7', '.cbt'],
]);
const BUILD_NAMES = new Set(BUILDS.map(folded));
/** The ending, or the whole name where that says what a program does with it. In a folder like `.git` any name can. */
function kindOf(real: string): string {
  const name = basename(folded(real));
  const kind = extname(name);
  const isNamed =
    [BUILD_NAMES.has(name), STARTING_NAMES.test(name), SETTINGS.test(name)].includes(true) ||
    ORDERS.test(basename(name, kind)) ||
    ORDER_FOLDERS.test(name);
  if (isNamed || (kind === '' && startsItself(real))) return name;
  return ARCHIVES.has(kind) ? '*archive' : `*${kind}`;
}
/** What a program goes by: the kind, and the folders that make a text an order. */
const marksOf = (real: string): Set<string> =>
  new Set([
    kindOf(real),
    ...folded(dirname(real))
      .split('/')
      .filter((part) => ORDER_FOLDERS.test(part)),
  ]);
