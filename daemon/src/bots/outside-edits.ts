import { XinuError } from '../errors.ts';
import { putNotice } from '../engine/health.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Edits } from './edits.ts';
import { draftOfFiles, filesIn, isFromDisk } from './file-proposals.ts';
import { botOf } from './home-paths.ts';
import type { Home, HomeFile } from './home-repo.ts';
import type { Proposal, ProposalQueue } from './proposals.ts';

const CODE = 'home_unusable';
/** So many files at once are no edit of a person. The rest is asked for when these have an answer. */
const MOST_AT_ONCE = 50;

export interface OutsideParts {
  store: () => Store;
  home: Home;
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
    store()
      .tx((t) => {
        const wrong = [...unusable];
        const wanted = new Map(edits.map((e) => [e.path, e]));
        for (const p of this.#open(t)) {
          const now = wanted.get(p.target);
          // It was changed again, or put back by hand.
          if (now === undefined || now.text !== filesIn(p)[0]?.text) this.#o.proposals.lapse(t, p.id);
          else wanted.delete(p.target);
        }
        const back: HomeFile[] = [];
        let room = MOST_AT_ONCE - this.#open(t).length;
        for (const edit of [...wanted.values()].sort((a, b) => (a.path < b.path ? -1 : 1))) {
          if (room <= 0) break;
          const outcome = this.#ask(t, edit);
          if (outcome === 'asked') room--;
          else if (outcome === 'rejected') back.push(edit);
          else wrong.push(edit.path);
        }
        this.#tell(t, wrong.sort());
        return back;
      })
      .forEach(({ path, text }) => home.putBack(path, text));
    // What a commit by hand changed is asked for now, so the branch may show again what is in force.
    if (branch !== null) home.takeBranch();
  }

  #open(t: Tx): Proposal[] {
    return this.#o.proposals.open(t, 'home_edit').filter(isFromDisk);
  }

  #ask(t: Tx, edit: HomeFile): 'asked' | 'rejected' | 'unusable' {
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
          ...draftOfFiles(t, home, [edit], true),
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
