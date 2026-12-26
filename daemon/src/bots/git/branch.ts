import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { defineFaultPoints, fault } from '../../engine/fault.ts';
import { staged } from './beside.ts';
import { readCommit, writeCommit } from './commits.ts';
import { FRESH, OID, Objects, damaged, flushFolder, putFile } from './objects.ts';
import { type RefLock, lockFile } from './ref-lock.ts';
import { changedTree, filesUnder } from './trees.ts';

FAULT: defineFaultPoints('home-branch', ['home_locked']);

export const BRANCH = 'refs/heads/main';
/** Commits made by hand that nobody has been asked about yet, each under its own name. */
const KEPT = 'refs/xinu/kept';
/**
 * What the owner made by hand and nobody is asked about any more: commits, and texts that were staged. It is theirs, so
 * it keeps a name for good, and goes along when the history is written anew.
 */
const DONE = 'refs/xinu/done';
/** What git leaves here while a merge, a rebase or the like waits for the owner. */
const AT_WORK = [
  ...['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'],
  'BISECT_LOG',
];
/** No reflog, so that nothing remembers an old commit, and no tidying up by itself. */
const CONFIG = `[core]
\trepositoryformatversion = 0
\tfilemode = false
\tbare = false
\tlogallrefupdates = false
\tsymlinks = false
[gc]
\tauto = 0
`;

/** What lies in `home/` and is no part of its history: the copy of the policy, and what a Mac leaves behind. */
const EXCLUDE = `/rules/\n.DS_Store\n${FRESH}*\n`;

/** The folder `.git`: objects, one branch and the index, and nothing that runs. */
export class Repository {
  readonly dir: string;
  readonly objects: Objects;

  constructor(dir: string) {
    this.dir = dir;
    this.objects = new Objects(join(dir, 'objects'));
  }

  /** Makes what is missing. HEAD comes last: with it git takes the folder for a repository. */
  make(): this {
    if (existsSync(join(this.dir, 'HEAD'))) return this;
    for (const folder of ['objects/pack', 'objects/info', 'refs/heads', 'refs/tags', 'info'])
      mkdirSync(join(this.dir, folder), { recursive: true, mode: 0o700 });
    putFile(join(this.dir, 'config'), CONFIG);
    putFile(join(this.dir, 'info', 'exclude'), EXCLUDE);
    putFile(join(this.dir, 'HEAD'), `ref: ${BRANCH}\n`);
    return this;
  }

  /** The commit of the branch. Null when there is none, or when something else than a commit stands there. */
  branch(): string | null {
    return this.#commitOf(BRANCH);
  }
  #read(file: string): string {
    const path = join(this.dir, file);
    return lstatSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, 'utf8') : '';
  }
  #commitOf(ref: string): string | null {
    const oid = this.#read(ref).trim();
    return OID.test(oid) ? oid : (this.#packed().get(ref) ?? null);
  }
  /** The names that git has put into one file while it tidied up. */
  #packed(): Map<string, string> {
    const rows = this.#read('packed-refs').matchAll(/^([0-9a-f]{40}) (\S+)$/gm);
    return new Map([...rows].map(([, oid = '', ref = '']) => [ref, oid]));
  }

  /** Every other name with what it points to: branches and tags of the owner, a stash, what was fetched. */
  others(): Map<string, string> {
    const found = this.#packed();
    const walk = (at: string): void => {
      const entries = existsSync(join(this.dir, at))
        ? readdirSync(join(this.dir, at), { withFileTypes: true })
        : [];
      for (const e of entries) {
        const ref = `${at}/${e.name}`;
        if (e.isDirectory()) walk(ref);
        // Git gives no name such an end.
        else if (!e.name.endsWith('.lock') && !e.name.startsWith(FRESH) && e.name !== '.DS_Store')
          found.set(ref, this.#read(ref).trim());
      }
    };
    walk('refs');
    return new Map(
      [...found].filter(
        ([ref]) => ref !== BRANCH && ![KEPT, DONE].some((ours) => ref.startsWith(`${ours}/`)),
      ),
    );
  }
  /** Whether git is in the middle of something. Its index and HEAD hold the state of that, so nobody may move them. */
  isAtWork(): boolean {
    return AT_WORK.some((name) => existsSync(join(this.dir, name)));
  }
  /** Where the branch stood before git moved it last. */
  before(): string | null {
    const oid = this.#read('ORIG_HEAD').trim();
    return OID.test(oid) ? oid : null;
  }
  /** The settings of another folder, and what it runs and leaves out, in the place of ours. */
  takeSettings(from: Repository): void {
    for (const name of ['config', 'description', 'hooks', 'info']) {
      rmSync(join(this.dir, name), { recursive: true, force: true });
      if (lstatSync(join(from.dir, name), { throwIfNoEntry: false }) !== undefined)
        cpSync(join(from.dir, name), join(this.dir, name), { recursive: true, verbatimSymlinks: true });
    }
    // A list of commits that git makes for others. It would name the old ones.
    rmSync(join(this.dir, 'info', 'refs'), { force: true });
    flushFolder(this.dir);
  }

  /** Where somebody can have committed: on the branch, and where HEAD stands when it was moved from there. */
  heads(): string[] {
    const head = this.#read('HEAD').trim();
    const ref = this.#branchOfHead();
    const at = ref !== null ? this.#commitOf(ref) : OID.test(head) ? head : null;
    return [...new Set([this.branch(), at])].filter((x) => x !== null);
  }
  #branchOfHead(): string | null {
    const ref = /^ref: (refs\/heads\/.+)$/.exec(this.#read('HEAD').trim())?.[1];
    // No name of git's has two dots in a row or a character of control, and one with them could lead out of the folder.
    return ref === undefined || /\.\.|\p{Cc}/u.test(ref) ? null : ref;
  }

  /** Whether HEAD names a new branch of the owner, on which nothing is committed yet. */
  #isBeforeFirst(): boolean {
    const ref = this.#branchOfHead();
    return ref !== null && ref !== BRANCH && this.#commitOf(ref) === null;
  }

  /** Whether HEAD names another branch, or a remote was added by hand. */
  changedByHand(): { head: boolean; remote: boolean } {
    return {
      head: this.#read('HEAD').trim() !== `ref: ${BRANCH}`,
      remote: /^\s*\[remote/m.test(this.#read('config')),
    };
  }

  /** Whether somebody has set something here, or has git run something. */
  hasOwnSettings(): boolean {
    const hooks = join(this.dir, 'hooks');
    const runs = existsSync(hooks) && readdirSync(hooks).some((name) => !name.endsWith('.sample'));
    return runs || this.#read('config') !== CONFIG;
  }

  /** Gives every head that is no commit of ours a name of its own, so that git never takes it for rubbish. */
  keepHeads(isOurs: (commit: string) => boolean): void {
    for (const head of this.heads()) if (!isOurs(head)) this.keep(head, head);
  }
  keep(name: string, commit: string): void {
    this.#name(KEPT, name, commit);
  }
  /** Nobody is asked about this one any more, or about a part of it. It stays as the owner made it. */
  putAside(name: string): void {
    const commit = this.kept().get(name);
    if (commit !== undefined && !this.done().has(name)) this.keepDone(name, commit);
  }
  keepDone(name: string, commit: string): void {
    this.#name(DONE, name, commit);
  }
  #name(folder: string, name: string, commit: string): void {
    mkdirSync(join(this.dir, folder), { recursive: true, mode: 0o700 });
    putFile(join(this.dir, folder, name), `${commit}\n`);
  }
  /** What the owner made by hand, with the whole name of each. */
  byHand(): Map<string, string> {
    const under = (folder: string, names: Map<string, string>): [string, string][] =>
      [...names].map(([name, commit]) => [`${folder}/${name}`, commit]);
    return new Map([...under(KEPT, this.kept()), ...under(DONE, this.done())]);
  }
  /** The same with one more commit, which has no name here. */
  byHandWith(commit: string): Map<string, string> {
    return this.byHand().set(`${KEPT}/${commit}`, commit);
  }
  /** One of these names, as another copy of this folder gave it. */
  takeByHand(ref: string, commit: string): void {
    const [folder, name = ''] = [KEPT, DONE].flatMap((f) =>
      ref.startsWith(`${f}/`) ? [f, ref.slice(f.length + 1)] : [],
    );
    if (folder === undefined || !OID.test(name)) throw damaged('a name of the pack');
    this.#name(folder, name, commit);
  }
  /** Each by the id that the commit had when it was found. */
  kept(): Map<string, string> {
    return this.#named(KEPT);
  }
  done(): Map<string, string> {
    return this.#named(DONE);
  }
  #named(folder: string): Map<string, string> {
    const dir = join(this.dir, folder);
    const names = [
      ...(existsSync(dir) ? readdirSync(dir) : []),
      ...[...this.#packed().keys()].flatMap((ref) =>
        ref.startsWith(`${folder}/`) ? [ref.slice(folder.length + 1)] : [],
      ),
    ];
    const found = new Map<string, string>();
    for (const name of names.filter((n) => OID.test(n)).sort()) {
      const commit = this.#commitOf(`${folder}/${name}`);
      if (commit !== null) found.set(name, commit);
    }
    return found;
  }
  forgetKept(name: string): void {
    const ref = `${KEPT}/${name}`;
    if (this.#packed().has(ref)) {
      const rows = this.#read('packed-refs').split('\n');
      putFile(join(this.dir, 'packed-refs'), rows.filter((row) => !row.endsWith(` ${ref}`)).join('\n'));
    }
    rmSync(join(this.dir, ref), { force: true });
  }

  /**
   * Moves the branch, and the index with it, so that `git status` shows what the owner changed and nothing else.
   * The index is made anew each time. A commit that somebody made by hand is kept first, and so is a text that is
   * staged, and none is made between the two, because git waits for the same locks. While git holds one the branch
   * stays where it is, and the next look moves it. While the owner has a new branch and nothing
   * committed on it, HEAD and the index stay for that first commit, and only our branch moves.
   */
  moveTo(commit: string, tree: string, isOurs: (commit: string) => boolean): void {
    const branch = this.#lock(BRANCH, commit);
    // Only who puts HEAD back has to keep others from committing where it stands.
    const isNew = this.#isBeforeFirst();
    const isElsewhere = !isNew && this.changedByHand().head;
    const head = isElsewhere && branch !== null ? this.#lock('HEAD', `ref: ${BRANCH}`) : null;
    try {
      if (branch === null || (isElsewhere && head === null)) return;
      this.keepHeads((at) => at === commit || isOurs(at));
      if (!isNew) {
        this.#keepUnreadIndex();
        this.#keepStaged(commit, tree);
        putFile(join(this.dir, 'index'), indexOf(filesUnder(this.objects, tree)), false);
      }
      FAULT: fault('home_locked');
      head?.put();
      branch.put();
    } finally {
      head?.release();
      branch?.release();
    }
  }
  /**
   * An index that we cannot read, in a newer form of git or damaged, stays beside the new one: only it names what the
   * owner has staged. Such a file is work of the owner, so no history is written anew from then on.
   */
  #keepUnreadIndex(): void {
    try {
      staged(this.dir);
    } catch {
      const index = join(this.dir, 'index');
      const aside = `${index}.kept-${Math.round(lstatSync(index).mtimeMs)}`;
      if (!existsSync(aside)) linkSync(index, aside);
    }
  }
  /** What is staged and stands in no commit loses its name with the index, so it gets a commit of its own. */
  #keepStaged(parent: string, tree: string): void {
    const has = (at: string): ((s: { path: string; oid: string }) => boolean) => {
      const files = filesUnder(this.objects, at);
      return ({ path, oid }) => files.get(path) === oid;
    };
    const now = has(tree);
    // What git only means to add, and what it has lost, has no text.
    let left = this.staged().filter((s) => !now(s) && this.objects.has(s.oid));
    for (const commit of [...this.heads(), ...this.kept().values(), ...this.done().values()]) {
      if (left.length === 0) return;
      const there = has(readCommit(this.objects, commit).tree);
      left = left.filter((s) => !there(s));
    }
    if (left.length === 0) return;
    const { objects } = this;
    const blobs = new Map(left.map(({ path, oid }) => [path, oid]));
    const { at } = readCommit(objects, parent);
    const message = 'staged by hand\n';
    const made = writeCommit(objects, { tree: changedTree(objects, tree, blobs), parent, at, message });
    this.keepDone(made, made);
  }
  /** What stands in the index, and nothing when it cannot be read. */
  staged(): { path: string; oid: string }[] {
    try {
      return staged(this.dir);
    } catch {
      return [];
    }
  }
  /** Nobody commits here any more: the folder is about to go. What it answers lets git in again. */
  close(): () => void {
    const locks = [this.#lock(BRANCH, ''), this.#lock('HEAD', '')];
    return () => {
      for (const lock of locks) lock?.release();
    };
  }
  #lock(ref: string, says: string): RefLock | null {
    return lockFile(join(this.dir, ref), `${says}\n`);
  }
}

/** Git's index, version 2. It names no sizes and times, so git compares the content of each file. */
function indexOf(files: ReadonlyMap<string, string>): Buffer {
  const rows = [...files].map(([path, oid]) => ({ name: Buffer.from(path), oid }));
  rows.sort((a, b) => a.name.compare(b.name));
  const head = Buffer.alloc(12);
  head.write('DIRC', 'latin1');
  head.writeUInt32BE(2, 4);
  head.writeUInt32BE(rows.length, 8);
  const parts = rows.map(({ name, oid }) => {
    // 62 bytes and the name, filled up with 1 to 8 zeros to a multiple of 8.
    const row = Buffer.alloc((Math.floor((62 + name.length) / 8) + 1) * 8);
    row.writeUInt32BE(0o100644, 24);
    row.write(oid, 40, 'hex');
    row.writeUInt16BE(Math.min(name.length, 0xfff), 60);
    name.copy(row, 62);
    return row;
  });
  const all = Buffer.concat([head, ...parts]);
  return Buffer.concat([all, createHash('sha1').update(all).digest()]);
}
