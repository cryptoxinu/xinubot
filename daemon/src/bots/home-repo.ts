import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Origin } from '@xinu/proto';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { KeptSignature } from '../policy/signed-items.ts';
import type { Store, Tx } from '../store/index.ts';
import { Repository } from './git/branch.ts';
import { byHand } from './git/beside.ts';
import { commitAt, history, parentsOf, readCommit, writeCommit } from './git/commits.ts';
import { merged } from './git/lines.ts';
import { OID, oidOf } from './git/objects.ts';
import { blobAt, changedTree, filesUnder, treeDiff } from './git/trees.ts';
import { editsOf } from './hand-work.ts';
import { showOnDisk } from './home-disk.ts';
import {
  commitsSince,
  type CommitInfo,
  type LoggedChange,
  type Verb,
  appliedOf,
  changesOf,
  findChange,
  addListed,
  headOf,
  lastChangeOf,
  listed,
  logChange,
  owedWords,
  setMeta,
  setOwedWords,
} from './home-log.ts';
import {
  HOME_FOLDERS,
  TakenNames,
  botOf,
  commonPath,
  kindOf,
  requireLength,
  requirePath,
  spaceOf,
} from './home-paths.ts';
import { MESSAGE, type MadeByHand, handCommit, keepChanges, madeByHand } from './kept-commits.ts';
import { finishSwap, rewrite } from './rewrite.ts';
import { bundleOf } from './transfer.ts';
import { NoPlainFile, type Replaced, WorkFiles } from './work-files.ts';

export type { CommitInfo, LoggedChange } from './home-log.ts';
export { importInto } from './transfer.ts';

export type Actor =
  | { kind: 'owner'; deviceId: string }
  | { kind: 'bot'; bot: string; runId: string }
  | { kind: 'system'; job: string };
/** `path` is relative to `home/`; a text of null removes the file. */
export interface HomeFile {
  path: string;
  text: string | null;
}
/** What stands on the disk and is not in force. */
export interface OutsideEdit extends HomeFile {
  /** It stands in none of the files, but in a commit made by hand, or in a file that ours has replaced. */
  kept?: true;
}
export interface HomeChange {
  verb: Verb;
  files: HomeFile[];
  actor: Actor;
  origin: Origin;
  proposalId?: string;
  /** A change id. */
  reverts?: string;
  /** The owner has signed the text of the proposal, and these files are what it showed. */
  signed?: KeptSignature;
  /** A few hundred bytes that the owner's bots wait for: it is done also where the disk has no room for an edit. */
  isOwed?: true;
}
export type Checked = { ok: true } | { ok: false; reason: string };
/**
 * `inForce`: what the file holds now, null for a new one. `verb`: what the change is; a look before there is one, as at an
 * editor, has none.
 */
export type Check = (path: string, text: string, inForce: string | null, verb?: Verb) => Checked;
/** `home/` at one commit. It reads objects and never the working files. */
export interface HomeView {
  readonly commit: string;
  read(path: string): string | null;
  /** The files below a folder, in order. */
  list(folder: string): string[];
  /** The same with the id of what each holds, so that a reader knows without reading what has changed. */
  files(folder: string): ReadonlyMap<string, string>;
}
export interface Rewritten {
  map: { oldCommit: string; newCommit: string }[];
  removedBlobs: string[];
}
/** `byHand`: the version stands in a commit of the owner's, and not in one of ours. */
export type EditVersion = (path: string, blobId: string, text: string, byHand: boolean) => string | null;

export interface HomeRepo {
  read(path: string): Promise<string | null>;
  list(prefix: string): Promise<string[]>;
  /** What is in force, for code inside a transaction or a read. Null before the first commit. */
  view(r: Reader): HomeView | null;
  /** One change, one commit, one `home.changed` event. */
  commit(c: HomeChange): Promise<CommitInfo>;
  /**
   * The same as a part of the caller's transaction: it is in force when that commits, and never half. Files that hold
   * the text already are left out; when none is left, nothing is committed and the last change of the file is answered.
   */
  commitIn(t: Tx, c: HomeChange): CommitInfo;
  history(path: string, limit: number): Promise<LoggedChange[]>;
  lastChange(r: Reader, path: string): LoggedChange | null;
  revert(commitOrChangeId: string, actor: Actor): Promise<CommitInfo>;
  /**
   * What taking a change back would write now, and the change. `conflict` when a later one touched the same lines.
   * `stays`: files that the change made and that are not taken away with it.
   */
  inverse(
    r: Reader,
    commitOrChangeId: string,
    stays?: (path: string) => boolean,
  ): { change: LoggedChange; files: HomeFile[] };
  /** A change with `home/` as it was before and after it. */
  sides(
    r: Reader,
    commitOrChangeId: string,
  ): { change: LoggedChange; before: HomeView | null; after: HomeView };
  outsideEdits(): Promise<OutsideEdit[]>;
  /** Throws for a text that cannot stand at this path. */
  check(path: string, text: string): void;
  /** In `wire`, through `Host.extend`. `*` stands for one part of a path, `**` for any number. */
  addCheck(glob: string, check: Check): void;
  /** In `wire`: runs in the transaction of each commit, after the commit is recorded. */
  onChange(fn: (t: Tx, c: HomeChange, info: CommitInfo) => void): void;
  versions(path?: string): AsyncIterable<{ path: string; blobId: string; text: string }>;
  /** `also` runs in the transaction that puts the new history in force. */
  rebuildHistory(edit: EditVersion, also?: (t: Tx, r: Rewritten) => void): Promise<Rewritten>;
  /**
   * With what the owner made by hand beside it, under its names. `withEdits`: also what the files hold and nobody has
   * answered, as one more commit made by hand.
   */
  exportAt(commit: string, withEdits?: boolean): Promise<Uint8Array>;
}

declare module '../host.ts' {
  interface PortMap {
    homeRepo: HomeRepo;
  }
}

FAULT: defineFaultPoints('home', [
  ...['home_objects', 'home_recorded', 'home_files'],
  'home_branch',
  ...['rewrite_objects', 'rewrite_recorded', 'rewrite_committed', 'rewrite_files', 'rewrite_old_away'],
  ...['rewrite_new_in', 'rewrite_old_gone'],
]);

export interface HomeParts {
  store: () => Store;
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  /** The folder `home/`. */
  root: string;
  /** Whether the disk has room for something new. */
  room(): boolean;
}

/** `open`: the files that nobody has been asked about, with the edit that asks. Null: it cannot be asked for. */
interface ByHand extends MadeByHand {
  open: Map<string, OutsideEdit | null>;
}
const STAGED = 'staged ';
/** A larger file is no text that somebody wrote. */
const MOST_READ = 2_000_000;
const isInFolders = (path: string): boolean => HOME_FOLDERS.some((folder) => path.startsWith(`${folder}/`));

/** What takes room away is always done. */
const FREES: readonly Verb[] = ['remove', 'forget'];

/**
 * The only code that writes the files of the owner, the spaces, the bots and the skills. A change is in force when the
 * database says so: its objects are on the disk before, and the branch and the working files follow after. Whatever a
 * crash cuts off is therefore either not in force or finished later, and is never taken for an edit from outside.
 */
export class Home implements HomeRepo {
  readonly #o: HomeParts;
  readonly #work: WorkFiles;
  readonly #checks: { form: RegExp; check: Check }[] = [];
  readonly #hooks: ((t: Tx, c: HomeChange, info: CommitInfo) => void)[] = [];
  #repository: Repository | null = null;
  /** Where the edits lie that the last look found in files that ours had replaced. */
  readonly #held = new Map<OutsideEdit, Replaced>();
  /** The commits made by hand that the last look found, by the name under which each is kept, and what it asks for. */
  readonly #byHand = new Map<string, ByHand>();
  /** Rewriting and copying the history wait for each other. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(o: HomeParts) {
    this.#o = o;
    this.#work = new WorkFiles(o.root);
  }

  /** At the first use: ends what a crash cut off. */
  get #git(): Repository {
    if (this.#repository === null) {
      mkdirSync(this.#o.root, { recursive: true, mode: 0o700 });
      finishSwap(this.#o.store(), this.#o.root, this.#work, this.#o.clock.now());
      const git = new Repository(join(this.#o.root, '.git')).make();
      this.#work.finish((oid) => (git.objects.has(oid) ? git.objects.body(oid, 'blob') : null));
      this.#repository = git;
    }
    return this.#repository;
  }
  /** Whether a commit is one of ours, also one from before the history was written anew. */
  readonly #isOurs = (commit: string): boolean =>
    this.#o.store().readTx((r) => findChange(r, commit) !== null);
  /** One of ours, or one made by hand that is done with and stays as it is. */
  #isDone(): (commit: string) => boolean {
    const left = this.#o.store().readTx((r) => listed(r, 'home_left'));
    return (commit) => left.has(commit) || this.#isOurs(commit);
  }

  view(r: Reader): HomeView | null {
    const commit = headOf(r);
    return commit === null ? null : this.#viewAt(commit);
  }
  #viewAt(commit: string): HomeView {
    const { objects } = this.#git;
    const { tree } = readCommit(objects, commit);
    return {
      commit,
      read(path) {
        const blob = blobAt(objects, tree, path);
        return blob === null ? null : objects.body(blob, 'blob').toString('utf8');
      },
      list: (folder) => [...filesUnder(objects, tree, folder.replace(/\/$/, '')).keys()].sort(),
      files: (folder) => filesUnder(objects, tree, folder.replace(/\/$/, '')),
    };
  }
  read(path: string): Promise<string | null> {
    return this.#now((r) => this.view(r)?.read(path) ?? null);
  }
  list(prefix: string): Promise<string[]> {
    return this.#now((r) => this.view(r)?.list(prefix) ?? []);
  }
  history(path: string, limit: number): Promise<LoggedChange[]> {
    return this.#now((r) => changesOf(r, path, limit));
  }
  lastChange(r: Reader, path: string): LoggedChange | null {
    return lastChangeOf(r, path);
  }
  #now<T>(fn: (r: Reader) => T): Promise<T> {
    return Promise.try(() => this.#o.store().readTx(fn));
  }

  addCheck(glob: string, check: Check): void {
    this.#checks.push({ form: formOf(glob), check });
  }
  onChange(fn: (t: Tx, c: HomeChange, info: CommitInfo) => void): void {
    this.#hooks.push(fn);
  }
  #inForce(path: string): string | null {
    return this.#o.store().readTx((r) => this.view(r)?.read(path) ?? null);
  }
  /** Throws `invalid_argument` with the name of the field for a text that cannot stand at this path. */
  check(path: string, text: string, inForce = this.#inForce(path), verb?: Verb): void {
    requirePath(path);
    requireLength(path, text);
    if (/\0|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text))
      throw new XinuError('invalid_argument', `${path} is no text`, { field: 'text', path });
    for (const { form, check } of this.#checks) {
      const found = form.test(path) ? check(path, text, inForce, verb) : { ok: true as const };
      if (!found.ok) throw new XinuError('invalid_argument', found.reason, { field: 'text', path });
    }
  }

  commit(c: HomeChange): Promise<CommitInfo> {
    return Promise.try(() => {
      const info = this.#o.store().tx((t) => this.commitIn(t, c));
      this.show();
      return info;
    });
  }

  commitIn(t: Tx, c: HomeChange): CommitInfo {
    if (!FREES.includes(c.verb) && c.isOwed !== true && !this.#o.room())
      throw new XinuError('disk_low', 'the disk has too little room');
    const { objects } = this.#git;
    const head = headOf(t);
    const base = head === null ? null : readCommit(objects, head).tree;
    // A file is of no conversation: a word of one that goes out of it was cleaned with the call that brings it.
    // As it was given: what the redactor would take out is refused, and not lost without a word.
    const view = head === null ? null : this.#viewAt(head);
    for (const { path, text } of c.files)
      if (text !== null) this.check(path, text, view?.read(path) ?? null, c.verb);
    const files = c.files.map((f) => ({ ...f, text: f.text === null ? null : t.clean(f.text, null) }));
    if (files.length === 0 || new Set(files.map((f) => f.path)).size < files.length)
      throw new XinuError('invalid_argument', 'a change names each of its files once');
    const blobs = new Map<string, string | null>();
    for (const { path, text } of files) {
      if (text === null) requirePath(path);
      const blob = text === null ? null : objects.write('blob', Buffer.from(text));
      if (base === null ? blob !== null : blobAt(objects, base, path) !== blob) blobs.set(path, blob);
    }
    const there = files[0] && lastChangeOf(t, files[0].path);
    if (blobs.size === 0) {
      if (there) return { commit: there.commit, changeId: there.changeId, paths: [], at: there.at };
      throw new XinuError('not_found', 'there is no such file');
    }
    refuseTwins(base === null ? [] : filesUnder(objects, base).keys(), blobs);
    const tree = changedTree(objects, base, blobs);
    const at = this.#o.clock.now();
    // An id without its prefix is a ULID.
    const changeId = this.#o.newId('prp').slice('prp_'.length);
    const paths = [...blobs.keys()].sort();
    const message = messageOf(c, paths, changeId);
    const commit = writeCommit(objects, { tree, parent: head, at, message });
    FAULT: fault('home_objects');
    const info: CommitInfo = { commit, changeId, paths, at };
    setMeta(t, 'home_commit', commit, at);
    logChange(t, {
      ...{ ...info, verb: c.verb, actor: nameOf(c.actor), origin: c.origin },
      ...(c.actor.kind === 'bot' ? { runId: c.actor.runId } : {}),
      ...(c.proposalId === undefined ? {} : { proposalId: c.proposalId }),
      ...(c.reverts === undefined ? {} : { reverts: c.reverts }),
    });
    const bots = new Set(paths.map(botOf));
    const [bot] = bots;
    t.append({
      type: 'home.changed',
      payload: { path: commonPath(paths), commit, ...(bots.size === 1 && bot ? { bot } : {}) },
    });
    for (const fn of this.#hooks) fn(t, c, info);
    FAULT: fault('home_recorded');
    return info;
  }

  /** Brings the branch and the working files to the commit in force. Called after each commit and at start. */
  show(): void {
    const store = this.#o.store();
    const git = this.#git;
    const { head, applied } = store.readTx((r) => ({ head: headOf(r), applied: appliedOf(r) }));
    if (head === null || head === applied) return;
    const treeAt = (commit: string): string => readCommit(git.objects, commit).tree;
    const [before, after] = [applied === null ? null : treeAt(applied), treeAt(head)];
    showOnDisk(this.#work, treeDiff(git.objects, before, after), (oid) => git.objects.body(oid, 'blob'));
    FAULT: fault('home_files');
    if (!git.isAtWork()) git.moveTo(head, after, this.#isDone());
    FAULT: fault('home_branch');
    store.tx((t) => setMeta(t, 'home_applied', head, this.#o.clock.now()));
  }

  revert(commitOrChangeId: string, actor: Actor): Promise<CommitInfo> {
    return Promise.try(() => {
      const info = this.#o.store().tx((t) => {
        const { change, files } = this.inverse(t, commitOrChangeId);
        const origin: Origin = actor.kind === 'owner' ? 'owner' : actor.kind === 'bot' ? 'agent' : 'system';
        return this.commitIn(t, { verb: 'revert', files, actor, origin, reverts: change.changeId });
      });
      this.show();
      return info;
    });
  }

  inverse(
    r: Reader,
    commitOrChangeId: string,
    stays: (path: string) => boolean = () => false,
  ): { change: LoggedChange; files: HomeFile[] } {
    const { objects } = this.#git;
    const change = findChange(r, commitOrChangeId);
    const head = headOf(r);
    if (change === null || head === null) throw new XinuError('not_found', 'there is no such change');
    const { tree, parent } = readCommit(objects, change.commit);
    if (parent === null) throw new XinuError('conflict', 'the first commit is not taken back');
    const now = readCommit(objects, head).tree;
    const text = (oid: string | null): string | null =>
      oid === null ? null : objects.body(oid, 'blob').toString('utf8');
    const files: HomeFile[] = [];
    const changes = treeDiff(objects, readCommit(objects, parent).tree, tree);
    // A creation, import or restoration can all add a bot. Only its own removal can end what it may do.
    for (const [path, { before }] of changes) {
      if (before === null && kindOf(path) === 'bot')
        throw new XinuError('conflict', 'remove the bot from its own page', { reason: 'remove' });
    }
    for (const [path, { before, after }] of changes) {
      const current = blobAt(objects, now, path);
      if (current === before || (before === null && stays(path))) continue;
      if (current === after) {
        files.push({ path, text: text(before) });
        continue;
      }
      const [base, mine, theirs] = [text(after), text(current), text(before)];
      const joined = base === null || mine === null || theirs === null ? null : merged(base, mine, theirs);
      if (joined === null) throw new XinuError('conflict', 'a later change touched the same lines', { path });
      if (joined !== mine) files.push({ path, text: joined });
    }
    if (files.length === 0) throw new XinuError('conflict', 'this change is taken back already');
    return { change, files };
  }

  sides(r: Reader, id: string): { change: LoggedChange; before: HomeView | null; after: HomeView } {
    const change = findChange(r, id);
    if (change === null) throw new XinuError('not_found', 'there is no such change');
    const { parent } = readCommit(this.#git.objects, change.commit);
    return {
      ...{ change, after: this.#viewAt(change.commit) },
      before: parent === null ? null : this.#viewAt(parent),
    };
  }

  outsideEdits(): Promise<OutsideEdit[]> {
    return Promise.try(() => this.outside().edits);
  }
  /**
   * What the disk holds that the commit in force does not: from the files, from a commit made by hand, and from files
   * that somebody wrote into after ours had replaced them.
   */
  outside(): { edits: OutsideEdit[]; unusable: string[]; branch: string | null } {
    this.show();
    this.payWords();
    const { objects } = this.#git;
    const head = this.#o.store().readTx(headOf);
    if (head === null) return { edits: [], unusable: [], branch: null };
    const { tree } = readCommit(objects, head);
    const files = filesUnder(objects, tree);
    const { edits, unusable } = editsOf(this.#work, [files]);
    const found: OutsideEdit[] = [...edits].map(([path, text]) => ({ path, text }));
    const branch = this.#git.branch();
    const isDone = this.#isDone();
    this.#git.keepHeads(isDone);
    this.#byHand.clear();
    for (const [name, commit] of this.#git.kept()) {
      const made = madeByHand(objects, commit, isDone);
      if (made === null) continue;
      const open: ByHand['open'] = new Map();
      for (const path of made.changes.keys()) {
        const text = this.#wantedBy(made, path, files);
        if (text === 'settled') continue;
        if (text === 'unusable') {
          open.set(path, null);
          if (isInFolders(path)) unusable.add(path);
          continue;
        }
        // Only the commit holds it for sure: the file may be put back.
        const seen = found.findIndex((e) => e.path === path && e.text === text.text);
        const edit: OutsideEdit = { path, ...text, kept: true };
        found.splice(seen < 0 ? found.length : seen, 1, edit);
        open.set(path, edit);
      }
      this.#byHand.set(name, { ...made, open });
    }
    this.forget([]);
    this.#held.clear();
    for (const r of this.#work.replaced()) {
      try {
        const text = this.#work.writtenSince(r);
        if (text === null || oidOf('blob', Buffer.from(text)) === files.get(r.path)) this.#work.forget(r);
        else {
          const edit: OutsideEdit = { path: r.path, text, kept: true };
          this.#held.set(edit, r);
          found.push(edit);
        }
      } catch {
        unusable.add(r.path);
      }
    }
    return { edits: found, unusable: [...unusable], branch: branch === head ? null : branch };
  }
  /** Whether we have put this text into the file ourselves since: whoever amends a commit of ours takes it along. */
  #wasOurs(base: string | null, path: string, blob: string | null): boolean {
    const { objects } = this.#git;
    return this.#o
      .store()
      .readTx((r) => commitsSince(r, path, base))
      .some((commit) => blobAt(objects, readCommit(objects, commit).tree, path) === blob);
  }
  /** What a commit made by hand asks for in one file: its text, with what came into the file since. */
  #wantedBy(
    { base, changes }: MadeByHand,
    path: string,
    files: ReadonlyMap<string, string>,
  ): { text: string | null } | 'settled' | 'unusable' {
    const { before = null, after = null } = changes.get(path) ?? {};
    const now = files.get(path) ?? null;
    if (after === now || this.#wasOurs(base, path, after)) return 'settled';
    if (!isInFolders(path)) return 'unusable';
    const { objects } = this.#git;
    const textOf = (oid: string | null): string | null =>
      oid === null ? null : objects.body(oid, 'blob').toString('utf8');
    try {
      const [was, mine, text] = [textOf(before), textOf(now), textOf(after)];
      if (['\0', '\uFFFD'].some((c) => text?.includes(c))) return 'unusable';
      if (before === now || was === null || mine === null || text === null) return { text };
      const joined = merged(was, mine, text);
      return joined === mine ? 'settled' : { text: joined ?? text };
    } catch (e) {
      if (e instanceof XinuError) return 'unusable';
      throw e;
    }
  }
  /** These are kept as proposals now, so nobody has to be asked of them again. What is left over of a commit is. */
  forget(edits: readonly OutsideEdit[]): void {
    for (const [name, { base, changes, open }] of this.#byHand) {
      const isLeft = (path: string): boolean => {
        const edit = open.get(path);
        return edit !== undefined && (edit === null || !edits.includes(edit));
      };
      const left = new Map([...changes].filter(([path]) => isLeft(path)));
      if (left.size === changes.size) continue;
      // The commit itself stays, with a name of ours, whatever is asked of it from here on.
      this.#git.putAside(name);
      this.#byHand.set(name, { base, changes: left, open });
      if (left.size === 0) this.#git.forgetKept(name);
      else keepChanges(this.#git, name, base, new Map([...left].map(([path, { after }]) => [path, after])));
    }
    for (const edit of edits) {
      const held = this.#held.get(edit);
      if (held !== undefined) this.#work.forget(held);
      this.#held.delete(edit);
    }
  }
  /** Puts the branch back on the commit in force, once git has ended what it is in the middle of. */
  takeBranch(): void {
    const head = this.#o.store().readTx(headOf);
    if (head !== null && this.#git.branch() !== head && !this.#git.isAtWork())
      this.#git.moveTo(head, readCommit(this.#git.objects, head).tree, this.#isDone());
  }
  /** What a file holds on the disk, null for none. Throws for what is no text. */
  onDisk(path: string): string | null {
    try {
      return this.#work.oidAt(path) === null ? null : this.#work.text(path);
    } catch (e) {
      if (e instanceof NoPlainFile) throw new XinuError('invalid_argument', `${path} is no text`);
      throw e;
    }
  }
  /** Puts other words in the place of an edit, unless it changed again since. */
  reword(edit: { path: string; text: string }, text: string): void {
    this.#work.reword(edit.path, oidOf('blob', Buffer.from(edit.text)), text);
  }
  /**
   * In the transaction that gives the vault what these edits hold: `text` is to stand in their place. `payWords` does it
   * afterwards, at once or, after a crash, at the next look, so nothing is taken for a new value and sealed again.
   */
  owe(t: Tx, edits: readonly { edit: OutsideEdit; text: string }[]): void {
    const words = edits.flatMap(({ edit, text }) =>
      edit.text === null ? [] : [{ path: edit.path, written: oidOf('blob', Buffer.from(edit.text)), text }],
    );
    setOwedWords(t, [...owedWords(t), ...words], this.#o.clock.now());
  }
  /** Puts those words in the place of the edits. */
  payWords(): void {
    const store = this.#o.store();
    const words = store.readTx(owedWords);
    if (words.length === 0) return;
    for (const { path, written, text } of words) this.#work.reword(path, written, text);
    store.tx((t) => setOwedWords(t, [], this.#o.clock.now()));
  }
  /** In the caller's transaction: the commits that hold these edits stay as they are, and nobody asks of them again. */
  leave(t: Tx, edits: readonly OutsideEdit[]): void {
    const names = [...this.#byHand].filter(([, { open }]) => edits.some((e) => open.get(e.path) === e));
    addListed(
      t,
      'home_left',
      names.map(([name]) => name),
      this.#o.clock.now(),
    );
  }

  /** What somebody else put into git, by a name for each: a commit that something leads to, or a file that is staged. */
  *others(): Generator<string> {
    const git = this.#git;
    const done = git.done();
    // What is left over of a commit is ours, and the commit itself is among those that are done with.
    const kept = [...git.kept()].flatMap(([name, commit]) => (done.has(name) ? [] : [commit]));
    const names = [...git.heads(), ...kept, ...done.values(), ...git.others().values()];
    const seen = new Set<string>();
    for (const name of [...names, git.before() ?? '']) {
      try {
        // A tag can say something of its own.
        if (OID.test(name) && git.objects.read(name).type === 'tag') yield name;
        const tip = commitAt(git.objects, name);
        if (tip === null) continue;
        for (const commit of byHand(git.objects, tip, (c) => seen.has(c) || this.#isOurs(c))) {
          seen.add(commit);
          yield commit;
        }
      } catch (e) {
        // What git itself has lost holds nothing that could be read.
        if (!(e instanceof XinuError)) throw e;
      }
    }
    const head = this.#o.store().readTx(headOf);
    const files = head === null ? new Map() : filesUnder(git.objects, readCommit(git.objects, head).tree);
    for (const { path, oid } of git.staged()) if (files.get(path) !== oid) yield `${STAGED}${oid} ${path}`;
  }
  /**
   * The texts that one of these brought, each with the one before it. Null when it is there no more. `ever`: also a text
   * that was staged once.
   */
  broughtBy(name: string, ever = false): { path: string; text: string; before: string | null }[] | null {
    const { objects } = this.#git;
    const textOf = (oid: string | null): string | null => {
      if (oid === null || !objects.has(oid)) return null;
      const { type, body } = objects.read(oid);
      const text = type === 'blob' && body.length <= MOST_READ ? body.toString('utf8') : null;
      return text?.includes('\0') === true ? null : text;
    };
    if (name.startsWith(STAGED)) {
      const [oid = '', path = ''] = name.slice(STAGED.length).split(/ (.*)/s);
      const isThere = ever || this.#git.staged().some((s) => s.oid === oid && s.path === path);
      const text = isThere ? textOf(oid) : null;
      return text === null ? null : [{ path, text, before: this.#inForce(path) }];
    }
    if (!objects.has(name)) return null;
    const { type, body } = objects.read(name);
    if (type === 'tag') {
      const said = body.toString('utf8');
      return [{ path: MESSAGE, text: said.slice(said.indexOf('\n\n') + 2), before: null }];
    }
    const { tree, message } = readCommit(objects, name);
    const [parent] = parentsOf(objects, name);
    const from = parent === undefined || !objects.has(parent) ? null : readCommit(objects, parent).tree;
    const files = [...treeDiff(objects, from, tree)].flatMap(([path, { before, after }]) => {
      const text = textOf(after);
      return text === null ? [] : [{ path, text, before: textOf(before) }];
    });
    return [{ path: MESSAGE, text: message, before: null }, ...files];
  }

  /** Whether the last look found it in a commit made by hand, so that the history has it. */
  isInHistory(edit: OutsideEdit): boolean {
    return [...this.#byHand.values()].some(({ open }) => open.get(edit.path) === edit);
  }

  /** Puts one file back as it is in force, unless it changed again since the owner saw it. */
  putBack(path: string, seen: string | null): void {
    const text = this.#inForce(path);
    if (text === seen) return;
    const bytes = (x: string | null): Buffer | null => (x === null ? null : Buffer.from(x));
    const held = bytes(seen);
    this.#work.replace(path, held === null ? null : oidOf('blob', held), bytes(text));
  }

  async *versions(path?: string): AsyncGenerator<{ path: string; blobId: string; text: string }> {
    const { objects } = this.#git;
    const head = this.#o.store().readTx(headOf);
    if (head === null) return;
    const told = new Set<string>();
    for (const { tree, parent } of history(objects, head)) {
      const before = parent === null ? null : readCommit(objects, parent).tree;
      for (const [at, { after }] of treeDiff(objects, before, tree)) {
        if (after === null || (path !== undefined && at !== path) || told.has(`${after} ${at}`)) continue;
        told.add(`${after} ${at}`);
        yield { path: at, blobId: after, text: objects.body(after, 'blob').toString('utf8') };
      }
      await Promise.resolve();
    }
  }

  rebuildHistory(edit: EditVersion, also?: (t: Tx, r: Rewritten) => void): Promise<Rewritten> {
    return this.#inTurn(() => {
      const { root, clock } = this.#o;
      this.show();
      return rewrite({ store: this.#o.store(), root, work: this.#work, old: this.#git, edit, also, clock });
    });
  }
  exportAt(commit: string, withEdits = false): Promise<Uint8Array> {
    return this.#inTurn(() => {
      const made = withEdits ? this.#editsAsCommit(commit) : null;
      return bundleOf(this.#git, commit, made === null ? undefined : this.#git.byHandWith(made));
    });
  }
  #editsAsCommit(commit: string): string | null {
    this.show();
    const { objects } = this.#git;
    // The files may show a later one by now.
    const shown = [commit, this.#o.store().readTx(headOf) ?? commit];
    const { edits } = editsOf(
      this.#work,
      shown.map((c) => filesUnder(objects, readCommit(objects, c).tree)),
    );
    const asked = new Map([...edits].filter(([path]) => kindOf(path) !== null));
    return asked.size === 0 ? null : handCommit(objects, commit, asked);
  }
  #inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const turn = this.#queue.then(fn);
    this.#queue = turn.catch(() => undefined);
    return turn;
  }

  /** A remote is nobody's but the owner's own: we never push, and health says that it is there. */
  hasRemote(): boolean {
    return this.#git.changedByHand().remote;
  }
}

const formOf = (glob: string): RegExp =>
  new RegExp(
    `^${glob
      .split(/(\*\*\/|\*\*|\*)/)
      .map((p) =>
        p === '**/'
          ? '(?:.*/)?'
          : p === '**'
            ? '.*'
            : p === '*'
              ? '[^/]*'
              : p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'),
      )
      .join('')}$`,
  );

const nameOf = (a: Actor): string =>
  a.kind === 'owner' ? `owner:${a.deviceId}` : a.kind === 'bot' ? `bot:${a.bot}` : `system:${a.job}`;

/** Ids, verbs and names that code chose. Nothing that a file holds. */
function messageOf(c: HomeChange, paths: readonly string[], changeId: string): string {
  const places = new Set(paths.map((p) => botOf(p) ?? spaceOf(p) ?? p.split('/')[0] ?? ''));
  const count = `${paths.length} ${paths.length === 1 ? 'file' : 'files'}`;
  const trailers = [
    ['Change', changeId],
    ['Actor', nameOf(c.actor)],
    ['Origin', c.origin],
    ['Run', c.actor.kind === 'bot' ? c.actor.runId : undefined],
    ['Proposal', c.proposalId],
    ['Reverts', c.reverts],
  ].flatMap(([name, value]) => (value === undefined ? [] : [`Xinu-${name}: ${value}`]));
  return `${c.verb}(${[...places].sort().join(', ')}): ${count}\n\n${trailers.join('\n')}\n`;
}

/**
 * Two names that differ only in the form of their letters are one file on the disk of a Mac, and no name is a file and a
 * folder. A name that this change takes away still counts, as the files follow the change one by one.
 */
function refuseTwins(there: Iterable<string>, changed: ReadonlyMap<string, string | null>): void {
  const names = new TakenNames();
  for (const path of there) names.take(path);
  for (const [path, blob] of changed) if (blob !== null) names.add(path);
}
