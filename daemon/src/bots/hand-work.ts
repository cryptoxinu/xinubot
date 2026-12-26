import { join } from 'node:path';
import { XinuError, diskError } from '../errors.ts';
import { Repository } from './git/branch.ts';
import { history, isWrittenHere, readCommit } from './git/commits.ts';
import { merged } from './git/lines.ts';
import { OID, type Objects, oidOf } from './git/objects.ts';
import { filesUnder, treeDiff } from './git/trees.ts';
import { TakenNames, inLettersOf, kindOf } from './home-paths.ts';
import { handCommit } from './kept-commits.ts';
import { WorkFiles } from './work-files.ts';

type Files = ReadonlyMap<string, string>;

/** What the files of a `home/` say and none of these trees does: the text by its path, null for a file that is gone. */
export function editsOf(
  work: WorkFiles,
  trees: readonly Files[],
): { edits: Map<string, string | null>; unusable: Set<string> } {
  const edits = new Map<string, string | null>();
  const unusable = new Set<string>();
  for (const path of new Set([...work.all(), ...trees.flatMap((t) => [...t.keys()])])) {
    try {
      const oid = work.oidAt(path);
      if (!trees.some((t) => (t.get(path) ?? null) === oid))
        edits.set(path, oid === null ? null : work.text(path));
    } catch {
      unusable.add(path);
    }
  }
  return { edits, unusable };
}

/** What a way back found of the owner's own hand in the `home/` that it put aside (R-542). Names, and no text. */
export interface HandWork {
  /** Files with a change that the owner is asked about again. */
  waits: string[];
  /** Files with something in them that nobody can be asked about. They lie aside. */
  unusable: string[];
  /** What the owner made there with git, in plain words. It lies aside. */
  git: string[];
  /** Not all of what lies aside can be read, so nobody knows whether there is more. */
  unread?: true;
}

const filesAt = (objects: Objects, commit: string): Files =>
  filesUnder(objects, readCommit(objects, commit).tree);
const textOf = (objects: Objects, oid: string | null | undefined): string | null =>
  oid === null || oid === undefined ? null : objects.body(oid, 'blob').toString('utf8');

/**
 * No history has what the owner changed in the files and nobody has answered. So it goes into the `home/` that came back
 * as a commit made by hand beside its branch, of which the next look asks. No file is written: where the text of before
 * is another one than the edit was made on, only what the owner changed is asked for. A second call makes the same.
 * `commit`: what is in force in `home`. `shown`: what the files of `aside` were made from, as the newer data says.
 */
export function bringHandWork(o: {
  aside: string;
  home: string;
  commit: string;
  shown: readonly string[];
}): HandWork {
  return orElse(() => bring(o), { waits: [], unusable: [], git: [], unread: true });
}

/**
 * The databases have changed places by now, so the way back waits for nothing that is damaged or that this user may not
 * open: it would fail in the same way at each start. Only a full disk stops it, as room comes back.
 */
function orElse<T, U>(does: () => T, other: U): T | U {
  try {
    return does();
  } catch (e) {
    const why = diskError(e);
    if (why instanceof XinuError && why.code === 'disk_low') throw why;
    return other;
  }
}

function bring(o: Parameters<typeof bringHandWork>[0]): HandWork {
  const old = new Repository(join(o.aside, '.git'));
  const fresh = new Repository(join(o.home, '.git'));
  const [first, ...more] = shownBy(old, o.shown);
  if (first === undefined) return { waits: [], unusable: [], git: [], unread: true };
  const base = filesAt(old.objects, first);
  const trees = [base, ...more.map((c) => filesAt(old.objects, c))];
  const work = new WorkFiles(o.aside);
  const { edits, unusable } = editsOf(work, trees);
  const isWhole = orElse(() => {
    addReplaced(work, trees, edits, unusable);
    return true;
  }, false);

  const now = filesAt(fresh.objects, o.commit);
  const lettersOf = inLettersOf(now.keys());
  const names = new TakenNames();
  for (const path of now.keys()) names.take(path);
  const wanted = new Map<string, string | null>();
  /** Whose text of now is known, by the name that the older data has for it. */
  const said = new Set<string>();
  for (const [path, text] of edits) {
    const here = lettersOf(path);
    if (kindOf(path) === null || (text !== null && !canStand(names, here))) {
      unusable.add(path);
      continue;
    }
    // Written in other letters, it is gone under the old name, and there under the new one.
    if (text === null && said.has(here)) continue;
    const mine = orElse(() => textOf(fresh.objects, now.get(here)), undefined);
    if (mine === undefined) {
      unusable.add(path);
      continue;
    }
    said.add(here);
    // Without the text that it was made on nobody knows which lines are the owner's, so all of it is asked for.
    const was = orElse(() => textOf(old.objects, base.get(path)), null);
    const asked =
      was === mine || was === null || mine === null || text === null
        ? text
        : (merged(was, mine, text) ?? text);
    if (asked !== mine) wanted.set(here, asked);
  }
  const git = orElse(() => madeWithGit(old, fresh, first, trees, edits), null);
  keepWanted(old, fresh, o.commit, said, wanted);
  const useless = [...unusable].filter((path) => ![...unusable].some((f) => path.startsWith(`${f}/`)));
  return {
    ...{ waits: [...wanted.keys()].sort(), unusable: useless.sort(), git: git ?? [] },
    ...(isWhole && git !== null ? {} : { unread: true as const }),
  };
}
/** Whether this can stand beside the others, or is one of them. */
function canStand(names: TakenNames, path: string): boolean {
  try {
    names.add(path);
    return true;
  } catch {
    return false;
  }
}

/** Without a word of the newer data it is the newest commit of ours, which says so itself. */
function shownBy(old: Repository, shown: readonly string[]): string[] {
  const known = shown.filter((c) => OID.test(c) && old.objects.has(c));
  const branch = old.branch();
  if (known.length > 0 || branch === null) return known;
  for (const { oid, message } of history(old.objects, branch))
    if (message.includes('\nXinu-Change: ') && isWrittenHere(old.objects, oid)) return [oid];
  return [];
}

/** What somebody wrote into a file after ours had taken its place. One place has room for one text. */
function addReplaced(
  work: WorkFiles,
  trees: readonly Files[],
  edits: Map<string, string | null>,
  unusable: Set<string>,
): void {
  for (const r of work.replaced()) {
    try {
      const text = work.writtenSince(r);
      const oid = text === null ? null : oidOf('blob', Buffer.from(text));
      if (oid === null || trees.some((t) => t.get(r.path) === oid) || edits.get(r.path) === text) continue;
      if (edits.has(r.path)) unusable.add(r.path);
      else edits.set(r.path, text);
    } catch {
      unusable.add(r.path);
    }
  }
}

/** With what the copy itself brought of this kind, where the owner has not changed the file again since. */
function keepWanted(
  old: Repository,
  fresh: Repository,
  commit: string,
  said: ReadonlySet<string>,
  wanted: Map<string, string | null>,
): void {
  const { objects } = fresh;
  const known = new Set([...old.kept().keys(), ...old.done().keys()]);
  const brought = [...fresh.kept()].filter(([name]) => !known.has(name));
  const { tree } = readCommit(objects, commit);
  for (const [, at] of brought)
    for (const [path, { after }] of treeDiff(objects, tree, readCommit(objects, at).tree))
      if (!said.has(path) && !wanted.has(path)) wanted.set(path, textOf(objects, after));
  const made = wanted.size === 0 ? null : handCommit(objects, commit, wanted);
  if (made !== null) fresh.keep(made, made);
  for (const [name] of brought) if (name !== made) fresh.forgetKept(name);
}

/** What only the `.git` aside has. */
function madeWithGit(
  old: Repository,
  fresh: Repository,
  shown: string,
  trees: readonly Files[],
  edits: ReadonlyMap<string, string | null>,
): string[] {
  const known = new Set([...fresh.kept().keys(), ...fresh.done().keys()]);
  for (const { oid } of history(old.objects, shown)) known.add(oid);
  const made = [...old.kept().keys(), ...old.done().keys(), ...old.heads()];
  const refs = [...old.others().keys()];
  const isNew = ({ path, oid }: { path: string; oid: string }): boolean => {
    const text = edits.get(path);
    const isOnDisk = typeof text === 'string' && oidOf('blob', Buffer.from(text)) === oid;
    return !isOnDisk && !trees.some((t) => t.get(path) === oid);
  };
  const all: [string, boolean][] = [
    ['commits', made.some((c) => !known.has(c))],
    ['branches', refs.some((ref) => ref.startsWith('refs/heads/'))],
    ['tags', refs.some((ref) => ref.startsWith('refs/tags/'))],
    ['a stash', refs.includes('refs/stash')],
    ['staged files', old.staged().some(isNew)],
    ['settings', old.hasOwnSettings()],
  ];
  return all.flatMap(([what, isThere]) => (isThere ? [what] : []));
}
