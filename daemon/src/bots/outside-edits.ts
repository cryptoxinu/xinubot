import { XinuError } from '../errors.ts';
import { putNotice } from '../engine/health.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Edits } from './edits.ts';
import { draftOfFiles, filesIn, isFromDisk, isKept } from './file-proposals.ts';
import { botOf } from './home-paths.ts';
import type { Home, OutsideEdit } from './home-repo.ts';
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
    const { settled, back, isWhole } = store().tx((t) => {
      const wrong = [...unusable];
      const wanted = new Set(edits);
      const settled: OutsideEdit[] = [];
      const inForce = home.view(t);
      for (const p of this.#open(t)) {
        const { path, text } = filesIn(p)[0] ?? { path: p.target, text: null };
        const same = [...wanted].filter((e) => e.path === path && e.text === text);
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
      return { settled, back, isWhole: inOrder.length <= room };
    });
    for (const { path, text } of back) home.putBack(path, text);
    home.forget(settled);
    // What a commit by hand changed is asked for now, so the branch may show again what is in force.
    if (branch !== null && isWhole) home.takeBranch();
  }

  #open(t: Tx): Proposal[] {
    return this.#o.proposals.open(t, 'home_edit').filter(isFromDisk);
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

  /** One card for all of them, written anew only when they are others. */
  #tell(t: Tx, paths: readonly string[]): void {
    const open = t
      .prepare(
        "SELECT id, body FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
      )
      .all([CODE]);
    const shown = paths.slice(0, 5).map((p) => p.slice(0, 100));
    const more = paths.length > shown.length ? ` and ${paths.length - shown.length} more` : '';
    const text = `These files were changed on the disk to something that cannot be used, so the last good text stays: ${shown.join(', ')}${more}.`;
    if (
      paths.length > 0 &&
      open.some((c) => (JSON.parse(String(c['body'])) as { text: string }).text === text)
    )
      return;
    for (const c of open) t.updateCard(String(c['id']), { state: 'superseded' });
    if (paths.length > 0 && !this.#toldBefore(t, text)) putNotice(t, { code: CODE, text });
  }

  /** The owner has read this and left the files as they are. */
  #toldBefore(t: Tx, text: string): boolean {
    const last = t
      .prepare(
        `SELECT body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get([CODE]);
    return last !== undefined && (JSON.parse(String(last['body'])) as { text: string }).text === text;
  }

  /** The owner does not want it: the file says again what is in force, unless it changed once more. */
  putBack(p: Proposal): void {
    if (isFromDisk(p)) for (const { path, text } of filesIn(p)) this.#o.home.putBack(path, text);
  }
}
