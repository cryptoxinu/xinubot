import { execFileSync, spawnSync } from 'node:child_process';

const MAX = 1024 * 1024 * 1024;

/** The person's own settings must not change what a check reads, and nothing may stand in for what a push would send. */
const PLAIN = [
  '--no-replace-objects',
  ...[
    'core.quotePath=false',
    'color.ui=false',
    'log.showSignature=false',
    'i18n.logOutputEncoding=UTF-8',
  ].flatMap((setting) => ['-c', setting]),
];

export function git(repo: string, args: readonly string[], input?: string): string {
  return gitBytes(repo, args, input).toString('utf8');
}

export function gitBytes(repo: string, args: readonly string[], input?: string): Buffer {
  return execFileSync('git', [...PLAIN, ...args], {
    cwd: repo,
    maxBuffer: MAX,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...(input === undefined ? {} : { input }),
  });
}

/** A commit, or an annotated tag, whose tagger stands as its author. */
export interface Commit {
  kind: 'commit' | 'tag';
  hash: string;
  authorName: string;
  authorEmail: string;
  committerName: string;
  committerEmail: string;
  message: string;
}

/** The commits that `git rev-list` names for these arguments, oldest first. */
export function commits(repo: string, revs: readonly string[]): Commit[] {
  const out = git(repo, [
    'log',
    '--reverse',
    '-z',
    '--format=%H%x01%an%x01%ae%x01%cn%x01%ce%x01%B',
    ...revs,
    '--',
  ]);
  return out
    .split('\0')
    .filter((s) => s !== '')
    .map((s) => {
      const [hash = '', authorName = '', authorEmail = '', committerName = '', committerEmail = '', ...rest] =
        s.split('\x01');
      return {
        kind: 'commit',
        hash,
        authorName,
        authorEmail,
        committerName,
        committerEmail,
        message: rest.join('\x01'),
      };
    });
}

export interface Annotated {
  /** The tag objects on the way, outermost first. */
  annotations: Commit[];
  /** What they lead to, when it is a commit. */
  commit: string | null;
}

/** Follows an object through its tags. */
export function annotated(repo: string, object: string): Annotated {
  const annotations: Commit[] = [];
  for (let at = object; ;) {
    const type = git(repo, ['cat-file', '-t', at]).trim();
    if (type !== 'tag') return { annotations, commit: type === 'commit' ? at : null };
    const [head = '', ...body] = git(repo, ['cat-file', 'tag', at]).split('\n\n');
    const [, name = '', email = ''] = /^tagger (.*) <(.*)> \d+ [+-]\d+$/m.exec(head) ?? [];
    annotations.push({
      ...{ kind: 'tag', hash: at, authorName: name, authorEmail: email },
      ...{ committerName: name, committerEmail: email, message: body.join('\n\n') },
    });
    at = /^object ([0-9a-f]+)$/m.exec(head)?.[1] ?? '';
  }
}

export function tags(repo: string): (Annotated & { name: string; object: string })[] {
  return git(repo, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/tags'])
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => {
      const [object = '', ref = ''] = l.split(' ');
      return { name: ref.slice('refs/tags/'.length), object, ...annotated(repo, object) };
    });
}

export interface Version {
  commit: string;
  path: string;
  blob: string;
}

/** Every file version these commits brought in, each blob and path once, with the first commit that held it. */
export function versions(repo: string, revs: readonly string[]): Version[] {
  const out = git(repo, [
    ...['log', '--reverse', '--raw', '--no-abbrev', '--no-renames', '-m', '--root', '-z', '--format=%x01%H'],
    ...revs,
    '--',
  ]);
  const seen = new Set<string>();
  const found: Version[] = [];
  let commit = '';
  let blob: string | null = null;
  for (const raw of out.split('\0')) {
    const token = raw.replace(/^\n+/, '');
    if (token.startsWith('\x01')) {
      commit = token.slice(1).trim();
      blob = null;
    } else if (token.startsWith(':')) {
      blob = token.split(' ')[3] ?? null;
    } else if (blob !== null) {
      const deleted = /^0+$/.test(blob);
      const key = `${blob} ${token}`;
      if (!deleted && !seen.has(key)) {
        seen.add(key);
        found.push({ commit, path: token, blob });
      }
      blob = null;
    }
  }
  return found;
}

/** How much one answer of git may hold. The history as a whole has no limit: it only ever grows. */
const PART = 256 * 1024 * 1024;

/** The ids in parts whose contents together stay within `most`. A larger content is a part of its own. */
function parts(repo: string, ids: readonly string[], most: number): string[][] {
  const sizes = git(repo, ['cat-file', '--batch-check=%(objectsize)'], ids.join('\n') + '\n').split('\n');
  const found: string[][] = [];
  let part: string[] = [];
  let held = 0;
  for (const [i, id] of ids.entries()) {
    // An object that is not here answers with words in place of a size, and takes no room.
    const size = Number(sizes[i]) || 0;
    if (part.length > 0 && held + size > most) {
      found.push(part);
      part = [];
      held = 0;
    }
    part.push(id);
    held += size;
  }
  return part.length === 0 ? found : [...found, part];
}

/** Reads many blobs with few processes. A submodule entry, which is no blob, reads as empty. */
export function readBlobs(repo: string, ids: readonly string[], most = PART): Map<string, Buffer> {
  const blobs = new Map<string, Buffer>();
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return blobs;
  for (const part of parts(repo, wanted, most)) readPart(repo, part, blobs);
  return blobs;
}

function readPart(repo: string, wanted: readonly string[], blobs: Map<string, Buffer>): void {
  const out = gitBytes(repo, ['cat-file', '--batch'], wanted.join('\n') + '\n');
  let at = 0;
  for (const id of wanted) {
    const end = out.indexOf(10, at);
    const [, type, size] = out.toString('utf8', at, end).split(' ');
    at = end + 1;
    if (type === undefined || type === 'missing' || size === undefined) {
      blobs.set(id, Buffer.alloc(0));
      continue;
    }
    const length = Number(size);
    blobs.set(id, type === 'blob' ? out.subarray(at, at + length) : Buffer.alloc(0));
    at += length + 1;
  }
}

/** Tracked files and new files that git does not ignore. */
export function treeFiles(repo: string): string[] {
  const out = git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  return [...new Set(out.split('\0').filter((s) => s !== ''))];
}

/** Those of the paths that `.gitignore` excludes, whether or not they are tracked. */
export function ignoredPaths(repo: string, paths: readonly string[]): Set<string> {
  if (paths.length === 0) return new Set();
  const run = spawnSync('git', ['check-ignore', '--no-index', '-z', '--stdin'], {
    cwd: repo,
    input: paths.join('\0') + '\0',
    encoding: 'utf8',
    maxBuffer: MAX,
  });
  if (run.status !== 0 && run.status !== 1) throw new Error(`git check-ignore failed: ${run.stderr}`);
  return new Set(run.stdout.split('\0').filter((s) => s !== ''));
}
