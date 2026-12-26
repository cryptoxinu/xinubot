import type { Labels } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Logger } from '../log.ts';
import type { Redactor } from '../ports.ts';
import { masked, valuesIn } from '../vault/file-text.ts';
import { KINDS } from '../vault/kinds.ts';
import { hasUnshown, hidesNothing, seen } from '../skills/hidden.ts';
import { allowing, hasPlainName, newScripts } from '../skills/scripts.ts';
import { filesAt, skillFolders } from '../skills/vouch.ts';
import type { Edits } from './edits.ts';
import { draftOfFiles, filesIn, isFromDisk, isKept } from './file-proposals.ts';
import { spacesOfName } from './file-spaces.ts';
import type { FileWords, SealedFile } from './file-words.ts';
import { botOf, kindOf } from './home-paths.ts';
import { addListed, listed } from './home-log.ts';
import type { Home, HomeFile, HomeView, OutsideEdit } from './home-repo.ts';
import { MESSAGE } from './kept-commits.ts';
import { isLong } from './long-diff.ts';
import { SPACES } from './names.ts';
import type { Proposal, ProposalQueue } from './proposals.ts';
import type { Roster } from './roster.ts';

const CODE = 'home_unusable';
const WAITS = 'vault_waits';
const IN_GIT = 'vault_in_git';
/** So many commits are read at one look. A branch with more of them is read over some minutes. */
const MOST_COMMITS = 100;
const MOST_NAMED = 5;
/** After so long the owner is told that an edit still waits to be sealed. */
const PATIENCE_MS = 15 * 60_000;
/** So many files at once are no edit of a person. The rest is asked for when these have an answer. */
const MOST_AT_ONCE = 50;

declare module '../host.ts' {
  interface PortMap {
    /** Asks the owner at once of what they changed in `home/` by hand. */
    outsideEdits: { look(): Promise<void> };
  }
}

export interface OutsideParts {
  store: () => Store;
  home: Home;
  roster: Roster;
  edits: Edits;
  proposals: ProposalQueue;
  redactor: () => Pick<Redactor, 'isKept'>;
  /** Null while nobody can seal. */
  words: () => FileWords | null;
  clock: Clock;
  log: () => Logger;
}

/**
 * The change of a script of a skill, with the line by which a signature on it lets these bytes run. One that is too long
 * for a card, or holds what nobody sees on a screen, is taken into `home/` without it: the card did not show it.
 */
function withScript(diff: string, file: HomeFile, view: HomeView | null): string {
  const [skill] = skillFolders([file.path]);
  if (skill === undefined || file.text === null) return diff;
  const [before, after] = [filesAt(view, skill.folder), filesAt(view, skill.folder, [file])];
  const isShown = hidesNothing(seen(file.text).hidden) && !hasUnshown(file.text);
  const scripts = isShown ? newScripts(before, after).filter(hasPlainName) : [];
  const whole = diff + allowing(skill.key, after, scripts);
  return isLong(whole) ? diff : whole;
}

/** What is told of these files, and whether there are more of which this chat hears no name. */
function noticeOf(paths: readonly string[], isMoreElsewhere: boolean): string {
  const shown = paths.slice(0, 5).map((p) => p.slice(0, 100));
  const more = paths.length > shown.length ? ` and ${paths.length - shown.length} more` : '';
  const end = 'changed on the disk to something that cannot be used, so the last good text stays';
  if (paths.length === 0) return `Something of another space was ${end}.`;
  const also = isMoreElsewhere ? ' So was something of another space.' : '';
  return `These files were ${end}: ${shown.join(', ')}${more}.${also}`;
}

/** Any version of these files without their values, and any message of a commit. `own`: see `SealedFile`. */
const cleaning =
  (files: readonly SealedFile[]) =>
  (path: string, text: string, own: boolean): string =>
    files.filter((f) => path === MESSAGE || f.path === path).reduce((s, f) => f.cleaned(s, own), text);

const waitsLine = (path: string): string =>
  `${path} holds something for the vault that could not be sealed yet, so your edit is not in use. Check that Xinu Host is running; the rest happens by itself.`;

/** "The commit 1a2b3c4d5e in the git history of home/ still holds a password." */
function inGitLine(found: readonly { name: string; kinds: readonly string[] }[]): string {
  const commits = found.filter(({ name }) => /^[0-9a-f]{40}$/.test(name));
  const kinds = [...new Set(found.flatMap((f) => f.kinds))];
  const what = kinds.length === 1 ? (kinds[0] ?? '') : 'things for the vault';
  if (commits.length === 0)
    return `What is staged in git in home/ still holds ${what}. It stays there until you stage the file again.`;
  const names = commits.slice(0, MOST_NAMED).map(({ name }) => name.slice(0, 10));
  const more = commits.length > names.length ? ` and ${commits.length - names.length} more` : '';
  const also = commits.length < found.length ? ' So does what is staged there.' : '';
  return commits.length === 1
    ? `The commit ${names[0] ?? ''} in the git history of home/ still holds ${what}.${also} I leave your own commits as they are, so it stays until you remove it with git.`
    : // The names first: behind "a password:" the redactor would take one for it.
      `The commits ${names.join(', ')}${more} in the git history of home/ still hold ${what}.${also} I leave your own commits as they are, so it stays until you remove it with git.`;
}

const stuckLine = (commit: string): string =>
  `The commit ${commit.slice(0, 10)} in the git history of home/ holds something that git has lost or that is too large, so I cannot copy it, and the history stays as it is, with the values that it holds. It stays so until you remove that commit with git.`;

/**
 * What somebody changed on the disk. It is in force nowhere: each file becomes one proposal, because any program of this
 * user can write there (rule 4). What cannot stand at all is told once, and the last good text goes on (rule 5).
 */
export class OutsideEdits {
  readonly #o: OutsideParts;
  /** The files that wait to be sealed: since when, and whether the owner was told. */
  readonly #waiting = new Map<string, { since: number; told: boolean }>();
  /** What was read of the commits made by hand, and which of them hold a value that nobody was told of. */
  readonly #read = new Set<string>();
  readonly #holding = new Set<string>();

  constructor(o: OutsideParts) {
    this.#o = o;
  }

  /** At start, and at most once a minute while a client is connected. */
  async look(): Promise<void> {
    // First, as the line about a file says what its commit holds as well.
    this.#readCommits();
    this.scan();
    if (await this.#seal()) this.scan();
    this.#tellCommits();
  }
  /** Somebody has to look again, also when no client is connected. */
  get isWaiting(): boolean {
    return this.#waiting.size > 0;
  }

  /** Whether the text holds something for the vault. Until it is sealed nobody is asked about it, and nobody told. */
  #waits({ path, text }: HomeFile): boolean {
    if (text === null || kindOf(path) === null) return false;
    const inForce = this.#o.store().readTx((r) => this.#o.home.view(r)?.read(path) ?? null);
    return valuesIn(this.#o.redactor(), path, text, inForce).length > 0;
  }

  /**
   * Takes the values out of what somebody wrote by hand: into the vault, and out of the file, of every commit made by
   * hand, and of the copies that ours keep of a file. Without an answer of the helper the next look tries again.
   */
  async #seal(): Promise<boolean> {
    const waiting = this.#o.home.outside().edits.filter((e) => this.#waits(e));
    let sealed: readonly OutsideEdit[] = [];
    try {
      if (waiting.length > 0) sealed = await this.#sealed(waiting);
      return sealed.length > 0;
    } finally {
      this.#patience(new Set(waiting.filter((e) => !sealed.includes(e)).map((e) => e.path)));
    }
  }
  async #sealed(waiting: readonly OutsideEdit[]): Promise<OutsideEdit[]> {
    const { store, home, words, log } = this.#o;
    const intake = words();
    if (intake === null) return [];
    const files = new Map<string, SealedFile>();
    const keyOf = (e: OutsideEdit): string => JSON.stringify([e.path, e.text]);
    for (const e of waiting) {
      if (files.has(keyOf(e))) continue;
      try {
        files.set(keyOf(e), await intake.take({ path: e.path, text: e.text ?? '' }));
      } catch (error) {
        log().error('bots.seal_edit', error, { path: e.path });
      }
    }
    const sealed = waiting.flatMap((edit) => {
      const file = files.get(keyOf(edit));
      return file === undefined ? [] : [{ edit, file }];
    });
    if (sealed.length === 0) return [];
    const write = (t: Tx, stays: boolean): void => {
      for (const f of files.values()) intake.write(t, f, { stays });
      home.owe(
        t,
        sealed.map(({ edit, file }) => ({ edit, text: file.text })),
      );
    };
    const inHistory = sealed.filter(({ edit }) => home.isInHistory(edit));
    let stays = false;
    try {
      if (inHistory.length === 0)
        store().tx((t) => {
          write(t, false);
          this.#noteSealed(t, [...files.values()]);
        });
      else
        await this.#withoutHistory(sealed, (t) => write(t, false)).catch((e: unknown) => {
          const why = e instanceof XinuError ? e.details : undefined;
          if (why?.['reason'] !== 'owners_work') log().error('bots.seal_history', e);
          stays = true;
          store().tx((t) => {
            write(t, true);
            this.#noteSealed(t, [...files.values()]);
            if (typeof why?.['commit'] === 'string') this.#tellStuck(t, why['commit']);
            // The commit stays with the value in it, so what it asked for is asked now, and never read from it again.
            home.leave(
              t,
              inHistory.map(({ edit }) => edit),
            );
            for (const { edit, file } of inHistory) this.askAgain(t, { path: edit.path, text: file.text });
            addListed(t, 'home_told', this.#coveredBy([...files.values()]), this.#o.clock.now());
          });
        });
    } catch (e) {
      for (const f of files.values()) await intake.undo(f);
      throw e;
    }
    home.payWords();
    if (stays) home.forget(inHistory.map(({ edit }) => edit));
    return sealed.map(({ edit }) => edit);
  }

  #holds(name: string, clean = cleaning([])): string[] {
    const redactor = this.#o.redactor();
    return (this.#o.home.broughtBy(name) ?? []).flatMap(({ path, text, before }) =>
      valuesIn(redactor, path, clean(path, text, true), before).map((f) => KINDS[f.kind].short),
    );
  }
  #readCommits(): void {
    let left = MOST_COMMITS;
    for (const name of this.#o.home.others()) {
      if (this.#read.has(name)) continue;
      if (left-- === 0) break;
      if (this.#holds(name).length > 0) this.#holding.add(name);
      this.#read.add(name);
    }
  }
  /** Those that hold nothing but what these files held: the line about the files says it. */
  #coveredBy(files: readonly SealedFile[]): string[] {
    const clean = cleaning(files);
    return [...this.#holding].filter((name) => this.#holds(name, clean).length === 0);
  }
  /** What these hold is in the vault now, so it may go from them when the history is written anew. */
  #noteSealed(t: Tx, files: readonly SealedFile[]): void {
    addListed(t, 'home_sealed', this.#coveredBy(files), this.#o.clock.now());
  }
  /** The one commit for which no history can be written anew, once. */
  #tellStuck(t: Tx, commit: string): void {
    const name = `stuck ${commit}`;
    if (listed(t, 'home_told').has(name)) return;
    putNotice(t, { code: IN_GIT, text: stuckLine(commit) });
    addListed(t, 'home_told', [name], this.#o.clock.now());
  }
  /** One line for what stays in git though no file holds it any more. The commits of the owner are never changed. */
  #tellCommits(): void {
    // What waits to be sealed may go from its commit as well.
    if (this.#holding.size === 0 || this.#waiting.size > 0) return;
    const told = this.#o.store().readTx((r) => listed(r, 'home_told'));
    const found = [...this.#holding]
      .filter((name) => !told.has(name))
      .map((name) => ({ name, kinds: [...new Set(this.#holds(name))] }))
      .filter(({ kinds }) => kinds.length > 0);
    if (found.length > 0)
      this.#o.store().tx((t) => {
        putNotice(t, { code: IN_GIT, text: inGitLine(found) });
        addListed(
          t,
          'home_told',
          found.map(({ name }) => name),
          this.#o.clock.now(),
        );
      });
    this.#holding.clear();
  }

  /** One notice for each file that has waited too long. It goes when the file waits no more. */
  #patience(paths: ReadonlySet<string>): void {
    const now = this.#o.clock.now();
    for (const path of this.#waiting.keys()) if (!paths.has(path)) this.#waiting.delete(path);
    for (const path of paths)
      if (!this.#waiting.has(path)) this.#waiting.set(path, { since: now, told: false });
    const due = [...this.#waiting].filter(([, w]) => !w.told && now - w.since >= PATIENCE_MS);
    this.#o.store().tx((t) => {
      const open = t
        .prepare(
          `SELECT id, json_extract(body, '$.text') AS text FROM cards
           WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?`,
        )
        .all([WAITS]);
      const still = new Set([...paths].map(waitsLine));
      for (const c of open)
        if (!still.has(String(c['text']))) t.updateCard(String(c['id']), { state: 'superseded' });
      // One of before a new start stands.
      const said = new Set(open.map((c) => String(c['text'])));
      for (const [path] of due) if (!said.has(waitsLine(path))) this.#tellWaits(t, path);
    });
    for (const [, w] of due) w.told = true;
  }
  #tellWaits(t: Tx, path: string): void {
    const spaces = spacesOfName(t, this.#o, path);
    const threadId = noticeThread(t, spaces ?? undefined);
    if (threadId === null) return;
    const labels: Labels = {
      ...{ spaces: spaces?.length === 1 ? [...spaces] : [], private: false },
      ...{ untrusted: false, privateSources: [] },
    };
    putNotice(t, { code: WAITS, text: waitsLine(path), threadId, labels });
  }
  /**
   * Writes the history anew without the values, as a purge does, with the items in the same transaction. Commits of the
   * owner that had to stay as they were before go along without what the vault holds of them since.
   */
  async #withoutHistory(
    sealed: readonly { edit: OutsideEdit; file: SealedFile }[],
    also: (t: Tx) => void,
  ): Promise<void> {
    const { home, redactor, store } = this.#o;
    const clean = cleaning(sealed.map(({ file }) => file));
    const before = new Map(
      [...store().readTx((r) => listed(r, 'home_sealed'))]
        .flatMap((name) => home.broughtBy(name, true) ?? [])
        .map((b) => [`${b.path}\0${b.text}`, b.before] as const),
    );
    await home.rebuildHistory((path, _, text, byHand) => {
      const was = before.get(`${path}\0${text}`);
      const now = clean(path, text, byHand);
      return !byHand || was === undefined ? now : masked(redactor(), path, now, was);
    }, also);
  }

  scan(): void {
    const { store, home } = this.#o;
    const { edits: all, unusable, branch } = home.outside();
    const edits = all.filter((e) => !this.#waits(e));
    const isWaiting = edits.length < all.length;
    const { settled, back } = store().tx((t) => {
      const wrong = [...unusable];
      const wanted = new Set(edits);
      const settled: OutsideEdit[] = [];
      const inForce = home.view(t);
      for (const p of this.#open(t)) {
        const { path, text } = filesIn(p)[0] ?? { path: p.target, text: null };
        const same = [...wanted].filter((e) => e.path === path && e.text === text);
        // The file held it until now, and this proposal goes when the file says something else. A commit asks for good.
        if (!isKept(p) && same.some((e) => e.kept === true)) {
          this.#o.proposals.lapse(t, p.id);
          continue;
        }
        for (const e of same) wanted.delete(e);
        settled.push(...same);
        // A text that only the proposal holds is wanted until it is in force. Any other was changed again, or put back.
        if (isKept(p) ? (inForce?.read(path) ?? null) === text : same.length === 0)
          this.#o.proposals.lapse(t, p.id);
      }
      const back: OutsideEdit[] = [];
      const room = MOST_AT_ONCE - this.#open(t).length;
      const inOrder = [...wanted].sort((a, b) => (a.path < b.path ? -1 : 1));
      for (const edit of inOrder.slice(0, Math.max(room, 0))) {
        const outcome = this.#ask(t, edit);
        if (outcome === 'unusable') wrong.push(edit.path);
        else settled.push(edit);
        if (outcome === 'rejected') back.push(edit);
      }
      this.#tell(t, [...new Set(wrong)].sort());
      return { settled, back };
    });
    for (const { path, text } of back) home.putBack(path, text);
    // What a commit by hand changed is kept beside it, so the branch may show what is in force. It goes from there last.
    // While something waits the branch stays too: its index can name what the owner staged.
    if (branch !== null && !isWaiting) home.takeBranch();
    home.forget(settled);
  }

  #open(t: Tx): Proposal[] {
    return this.#o.proposals.open(t, 'home_edit').filter(isFromDisk);
  }

  /** The proposal that alone held this text cannot be accepted any more. */
  askAgain(t: Tx, { path, text }: HomeFile, kept = true): void {
    this.#ask(t, { path, text, ...(kept ? { kept } : {}) });
  }

  #ask(t: Tx, edit: OutsideEdit): 'asked' | 'rejected' | 'unusable' {
    const { home, edits, proposals } = this.#o;
    const bot = botOf(edit.path);
    try {
      if (edit.text !== null) home.check(edit.path, edit.text);
      const { files, items } = edits.sort(t, [edit]);
      if (files.length === 0 && items.length === 0) return 'rejected';
      const file = { path: edit.path, text: edit.text };
      const draft = draftOfFiles(t, this.#o, [file], {
        outside: true,
        ...(edit.kept === undefined ? {} : { kept: true }),
      });
      // What is too large for one event leaves nothing behind.
      t.savepoint(() =>
        proposals.queue(t, {
          ...{ kind: 'home_edit', origin: 'untrusted', tainted: true },
          ...{ ...draft, diff: withScript(draft.diff, file, home.view(t)) },
          source: { outside: true, ...(bot === null ? {} : { bot }) },
          labels: { spaces: [], private: false, untrusted: true, privateSources: [] },
        }),
      );
      return 'asked';
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      return e.details?.['reason'] === 'rejected_before' ? 'rejected' : 'unusable';
    }
  }

  /**
   * One card for all of them, written anew only when they are others. A name that belongs to the other space is told in
   * a chat of that space, and here no more than that there is something.
   */
  #tell(t: Tx, paths: readonly string[]): void {
    const files = paths.map((path) => ({ path, spaces: spacesOfName(t, this.#o, path) }));
    const texts = new Map<string, { text: string; labels: Labels }>();
    const first = noticeThread(t);
    for (const threadId of new Set([first, ...SPACES.map((s) => noticeThread(t, [s]))])) {
      if (threadId === null || files.length === 0) continue;
      const space = String(t.prepare('SELECT space FROM threads WHERE id = ?').get([threadId])?.['space']);
      const here = files.filter((f) => f.spaces?.includes(space) ?? true);
      const isElsewhere = (f: (typeof files)[number]): boolean => f.spaces?.includes(space) === false;
      // Each is told once: here, or where the chat of before may not name it.
      if (threadId !== first && !here.some((f) => !this.#isShownIn(t, first, f.spaces))) continue;
      const isOfSpace = here.some((f) => f.spaces?.length === 1);
      texts.set(threadId, {
        text: noticeOf(
          here.map((f) => f.path),
          files.some(isElsewhere),
        ),
        labels: {
          ...{ spaces: isOfSpace ? [space] : [], private: false },
          ...{ untrusted: false, privateSources: [] },
        },
      });
    }
    const all = t
      .prepare(
        `SELECT id, thread_id, state, json_extract(body, '$.text') AS text FROM cards
         WHERE kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY +rowid DESC`,
      )
      .all([CODE]);
    for (const [threadId, { text }] of texts) {
      // An open one stands, and one that the owner has read, leaving the files as they are, is not told again.
      const last = all.find((c) => c['thread_id'] === threadId);
      if (last?.['text'] === text) texts.delete(threadId);
      if (last?.['text'] === text && last['state'] === 'open') all.splice(all.indexOf(last), 1);
    }
    for (const c of all) if (c['state'] === 'open') t.updateCard(String(c['id']), { state: 'superseded' });
    for (const [threadId, { text, labels }] of texts) putNotice(t, { code: CODE, text, threadId, labels });
  }
  #isShownIn(t: Tx, threadId: string | null, spaces: readonly string[] | null): boolean {
    const row =
      threadId === null ? undefined : t.prepare('SELECT space FROM threads WHERE id = ?').get([threadId]);
    return row !== undefined && (spaces?.includes(String(row['space'])) ?? true);
  }

  /** The owner does not want it: the file says again what is in force, unless it changed once more. */
  putBack(p: Proposal): void {
    if (isFromDisk(p)) for (const { path, text } of filesIn(p)) this.#o.home.putBack(path, text);
  }
}
