import type { JsonObject, Labels, View, ViewCard } from '@xinu/proto';
import { idMaker } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Row, SqlDriver, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { cardBlocks } from './cut.ts';
import { shown } from './compose.ts';
import { difference } from './change.ts';
import { fallbackOf } from './fallback.ts';
import { filesOf } from './pictures.ts';

/** The rows of the views (07-contracts, section 13.20). Each is written in the transaction of its card. */

type Reader = Pick<SqlDriver, 'prepare'>;
type By = 'bot' | 'owner' | 'code';

export interface StoredView {
  id: string;
  bot: string;
  space: string;
  threadId: string;
  cardId: string;
  rev: number;
  /** As it was checked, with the parts that no app draws yet. */
  whole: View;
  labels: Labels;
  untrusted: boolean;
  keptAt: number | null;
}
export interface Revision {
  rev: number;
  whole: View;
  by: By;
  change: string;
  at: number;
}
/** What one more revision holds beside the view itself. */
interface Written {
  by: By;
  labels: Labels;
  /** The line for the list of versions; the first one has none. */
  change?: string;
}

const KEPT_REVISIONS = 10;

const json = (r: Row, key: string): unknown => JSON.parse(String(r[key]));

export function readView(r: Reader, id: string): StoredView | null {
  const row = r.prepare('SELECT * FROM views WHERE id = ? AND removed_at IS NULL').get([id]);
  if (row === undefined) return null;
  return {
    ...{ id, bot: String(row['bot']), space: String(row['space']), threadId: String(row['thread_id']) },
    ...{ cardId: String(row['card_id']), rev: Number(row['rev']), whole: json(row, 'body') as View },
    ...{ labels: json(row, 'labels') as Labels, untrusted: row['origin'] === 'untrusted' },
    keptAt: row['kept_at'] === null ? null : Number(row['kept_at']),
  };
}

export function readRevision(r: Reader, id: string, rev: number): Revision | null {
  const row = r.prepare('SELECT * FROM view_revs WHERE view_id = ? AND rev = ?').get([id, rev]);
  if (row === undefined) return null;
  return {
    ...{ rev, whole: json(row, 'body') as View, by: row['by'] as By },
    ...{ change: String(row['change']), at: Number(row['created_at']) },
  };
}

/** The revision of the version before the one that stands, or 0: every later one is this version, with newer rows (R-620). */
export function versionBefore(r: Reader, view: Pick<StoredView, 'id' | 'rev'>): number {
  const row = r
    .prepare('SELECT max(rev) AS rev FROM view_revs WHERE view_id = ? AND rev < ?')
    .get([view.id, view.rev]);
  return Number(row?.['rev'] ?? 0);
}

/** Whether what was said of this revision is meant for the version that stands. */
export const isOfVersion = (r: Reader, view: Pick<StoredView, 'id' | 'rev'>, rev: unknown): boolean =>
  typeof rev === 'number' && rev <= view.rev && rev > versionBefore(r, view);

/** The newest view that this bot made in a conversation, to name it to a bot that has named none. */
export function newestOf(r: Reader, o: { bot: string; threadId: string }): string | null {
  const row = r
    .prepare('SELECT id FROM views WHERE thread_id = ? AND bot = ? AND removed_at IS NULL ORDER BY id DESC')
    .get([o.threadId, o.bot]);
  return row === undefined ? null : String(row['id']);
}

/** The card of a view, and the same in words. The body says whether there is more behind the card than it shows. */
export function cardOf(whole: View, asPage: boolean): { body: ViewCard; fallback: string } {
  const view = shown(whole);
  const page = asPage || cardBlocks(view).length < view.blocks.length;
  return {
    body: { viewId: view.id, rev: view.rev, ...(page ? { page } : {}) },
    fallback: fallbackOf(view),
  };
}

/** Whether the bot has asked for a page, and not only had more to show than a card takes. */
export const askedAsPage = (card: Pick<ViewCard, 'page'>, whole: View): boolean =>
  card.page === true && cardOf(whole, false).body.page !== true;

export class ViewRows {
  readonly #clock: Clock;
  readonly #blobs: () => BlobStore;
  readonly #newId: ReturnType<typeof idMaker>;

  constructor(p: { clock: Clock; blobs: () => BlobStore }) {
    this.#clock = p.clock;
    this.#blobs = p.blobs;
    this.#newId = idMaker(p.clock);
  }

  newId(): string {
    return this.#newId('vw');
  }

  add(
    t: Tx,
    v: { bot: string; space: string; threadId: string; cardId: string; whole: View; untrusted: boolean },
    w: Written,
  ): void {
    const { whole } = v;
    t.prepare(
      `INSERT INTO views (id, bot, space, thread_id, card_id, rev, title, body, labels, origin, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[whole.id, v.bot, v.space, v.threadId, v.cardId, whole.rev, whole.title, JSON.stringify(whole)],
      ...[JSON.stringify(w.labels), v.untrusted ? 'untrusted' : 'trusted', this.#clock.now()],
    ]);
    this.#revision(t, whole, w);
  }

  /** The next revision. An open app is told which blocks moved, by their ids. Labels are only ever added. */
  next(t: Tx, before: StoredView, whole: View, w: Written & { untrusted: boolean }): void {
    const { blocks, line } = difference(shown(before.whole), shown(whole));
    t.prepare('UPDATE views SET rev = ?, title = ?, body = ?, labels = ?, origin = ? WHERE id = ?').run([
      ...[whole.rev, whole.title, JSON.stringify(whole)],
      JSON.stringify(unionLabels(before.labels, w.labels)),
      ...[before.untrusted || w.untrusted ? 'untrusted' : 'trusted', whole.id],
    ]);
    this.#revision(t, whole, { ...w, change: w.change ?? line });
    // Counted and not reckoned from the number: newer rows raise that too.
    const old = t
      .prepare('SELECT rev FROM view_revs WHERE view_id = ? ORDER BY rev DESC LIMIT 1 OFFSET ?')
      .get([whole.id, KEPT_REVISIONS]);
    if (old !== undefined) this.prune(t, whole.id, Number(old['rev']));
    const payload = { viewId: whole.id, rev: whole.rev, blocks };
    t.append({ type: 'view.changed', threadId: before.threadId, payload });
  }

  /**
   * The same version with the rows that its sources have now (R-620). It takes the place of what stood there, so that no
   * version of the owner goes for it.
   */
  redraw(t: Tx, before: StoredView, whole: View, w: { labels: Labels; untrusted: boolean }): void {
    t.prepare('UPDATE views SET rev = ?, title = ?, body = ?, labels = ?, origin = ? WHERE id = ?').run([
      ...[whole.rev, whole.title, JSON.stringify(whole)],
      JSON.stringify(unionLabels(before.labels, w.labels)),
      ...[before.untrusted || w.untrusted ? 'untrusted' : 'trusted', whole.id],
    ]);
    // The new references first, so that a file in both is never without one.
    for (const sha of filesOf(whole)) this.#blobs().addRef(t, sha);
    for (const sha of filesOf(before.whole)) this.#blobs().dropRef(t, sha);
    t.prepare('UPDATE view_revs SET rev = ?, body = ? WHERE view_id = ? AND rev = ?').run([
      ...[whole.rev, JSON.stringify(whole), whole.id, before.rev],
    ]);
  }

  #revision(t: Tx, whole: View, { by, change = '' }: Written): void {
    for (const sha of filesOf(whole)) this.#blobs().addRef(t, sha);
    t.prepare(
      'INSERT INTO view_revs (view_id, rev, body, by, change, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run([whole.id, whole.rev, JSON.stringify(whole), by, change, this.#clock.now()]);
  }

  /** Takes the revisions up to this one away, and lets their files go. */
  prune(t: Tx, id: string, upTo: number): void {
    const old = t.prepare('SELECT rev, body FROM view_revs WHERE view_id = ? AND rev <= ?').all([id, upTo]);
    for (const row of old) {
      for (const sha of filesOf(json(row, 'body') as View)) this.#blobs().dropRef(t, sha);
      t.prepare('DELETE FROM view_revs WHERE view_id = ? AND rev = ?').run([id, row['rev'] ?? 0]);
    }
  }

  /** With its revisions, what stood in its controls and what was learnt from it. */
  delete(t: Tx, id: string): void {
    this.prune(t, id, Number.MAX_SAFE_INTEGER);
    t.prepare('DELETE FROM views WHERE id = ?').run([id]);
  }

  saveState(t: Tx, view: { id: string; rev: number }, state: JsonObject): void {
    t.prepare(
      `INSERT INTO view_state (view_id, state, rev, created_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (view_id) DO UPDATE SET state = ?2, rev = ?3, created_at = ?4`,
    ).run([view.id, JSON.stringify(state), view.rev, this.#clock.now()]);
  }
}

export function readState(r: Reader, id: string): JsonObject | null {
  const row = r.prepare('SELECT state FROM view_state WHERE view_id = ?').get([id]);
  return row === undefined ? null : (json(row, 'state') as JsonObject);
}
