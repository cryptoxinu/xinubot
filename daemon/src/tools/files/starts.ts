import { basename, extname } from 'node:path';
import { folded } from '../paths/sensitive.ts';
import { BUILDS, type Written, isPlainDocument, isPlainPlace } from './plain-document.ts';

/**
 * What a file does once it stands there (R-535). `itself`: something starts it, or takes orders from it, without the owner
 * asking for that. `later`: somebody has to run it, as a script or a Makefile. Undefined: a document that is only read.
 */
export type Starts = 'itself' | 'later';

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

/** Whether this place alone makes a file start by itself. */
export function startsItself(real: string): boolean {
  const parts = folded(real).split('/').slice(1);
  const name = parts.at(-1) ?? '';
  return (
    parts.some((part) => STARTING_FOLDERS.has(part) || BUNDLES.test(part)) ||
    STARTING_KINDS.has(extname(name)) ||
    STARTING_NAMES.test(name) ||
    GIT_HOOKS.test(name)
  );
}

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
  // Scripts and whatever a page loads are taken out of it once a stranger had a word in it.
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

/** Of a file that gets another place: only what the new one makes of it counts, for what it was it stays. */
export function startsAfterMove(from: string, to: string): Starts | undefined {
  if (startsItself(to)) return startsItself(from) ? undefined : 'itself';
  const [was, is] = [kindAt(from), kindAt(to)];
  return is === 'plain' || is === was ? undefined : 'later';
}
const BUILD_NAMES = new Set(BUILDS.map(folded));
function kindAt(real: string): string {
  const whole = folded(real);
  const name = basename(whole);
  const written = { path: real, before: null, next: new Uint8Array() };
  if (startsOf(written) === undefined) return 'plain';
  return BUILD_NAMES.has(name) ? name : `kind:${extname(name)}`;
}
