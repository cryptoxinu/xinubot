import type { Labels } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Edits } from './edits.ts';
import { draftOfFiles, filesIn, isFromDisk, isKept } from './file-proposals.ts';
import { spacesOfName } from './file-spaces.ts';
import { botOf } from './home-paths.ts';
import type { Home, HomeFile, OutsideEdit } from './home-repo.ts';
import { SPACES } from './names.ts';
import type { Proposal, ProposalQueue } from './proposals.ts';
import type { Roster } from './roster.ts';

const CODE = 'home_unusable';
/** So many files at once are no edit of a person. The rest is asked for when these have an answer. */
const MOST_AT_ONCE = 50;

export interface OutsideParts {
  store: () => Store;
  home: Home;
  roster: Roster;
  edits: Edits;
  proposals: ProposalQueue;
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

/**
 * What somebody changed on the disk. It is in force nowhere: each file becomes one proposal, because any program of this
 * user can write there (rule 4). What cannot stand at all is told once, and the last good text goes on (rule 5).
 */
export class OutsideEdits {
  readonly #o: OutsideParts;

  constructor(o: OutsideParts) {
    this.#o = o;
  }

  /** At start, and at most once a minute while a client is connected. */
  scan(): void {
    const { store, home } = this.#o;
    const { edits, unusable, branch } = home.outside();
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
    if (branch !== null) home.takeBranch();
    home.forget(settled);
  }

  #open(t: Tx): Proposal[] {
    return this.#o.proposals.open(t, 'home_edit').filter(isFromDisk);
  }

  /** The proposal that alone held this text cannot be accepted any more. */
  askAgain(t: Tx, { path, text }: HomeFile): void {
    this.#ask(t, { path, text, kept: true });
  }

  #ask(t: Tx, edit: OutsideEdit): 'asked' | 'rejected' | 'unusable' {
    const { home, edits, proposals } = this.#o;
    const bot = botOf(edit.path);
    try {
      if (edit.text !== null) home.check(edit.path, edit.text);
      const { files, items } = edits.sort(t, [edit]);
      if (files.length === 0 && items.length === 0) return 'rejected';
      // What is too large for one event leaves nothing behind.
      t.savepoint(() =>
        proposals.queue(t, {
          ...{ kind: 'home_edit', origin: 'untrusted', tainted: true },
          ...draftOfFiles(t, this.#o, [{ path: edit.path, text: edit.text }], {
            outside: true,
            ...(edit.kept === undefined ? {} : { kept: true }),
          }),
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
         WHERE kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY created_at DESC, id DESC`,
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
