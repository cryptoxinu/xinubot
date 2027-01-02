import type { KeptView, View, ViewPlaces, ViewRevision } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { DAY_MS } from '../retention/night.ts';
import { TITLE as OPINION } from '../second-opinion/card.ts';
import type { Row, Tx } from '../store/index.ts';
import { cardBlocks } from './cut.ts';
import { shown } from './compose.ts';
import { opinionFallback } from './fallback.ts';
import { learnFrom, unlearn } from './learn.ts';
import { fold } from './rows.ts';
import {
  type StoredView,
  type ViewRows,
  askedAsPage,
  cardOf,
  isOfCode,
  readRevision,
  readView,
  viewCard,
} from './store.ts';
import { cleaned, shortened } from './words.ts';

/** What the owner keeps of the screens of a bot: names, places, versions, and the way back of each (R-417, R-418). */

type Reader = Pick<Tx, 'prepare'>;

const MOST_OF_A_BOT = 40;
function roomForPage(r: Reader, view: { bot: string; id: string }): void {
  const full = r
    .prepare(
      "SELECT 1 FROM views WHERE bot=? AND id<>? AND removed_at IS NULL AND json_type(body,'$.free')='object' LIMIT 1 OFFSET 4",
    )
    .get([view.bot, view.id]);
  if (full)
    throw new XinuError(
      'conflict',
      'Five free pages are already kept for this bot. Remove one to add another.',
    );
}
const MOST_ON_HOME = 12;
const NAME_LENGTH = 80;
/** A removed view can be brought back so long. */
const REMOVED_MS = 30 * DAY_MS;
/** A revision that is older goes, but for the one that stands. */
const REVISION_MS = 90 * DAY_MS;
/** What is removed so soon after it was kept was no good example. */
const AT_ONCE_MS = 60_000;

const NOWHERE: ViewPlaces = { pin: false, home: false, widget: false };
const COLUMNS = `v.id, v.bot, v.space, v.thread_id, v.card_id, v.name, v.title, v.rev, v.kept_at, v.places, v.removed_at,
  ifnull((SELECT r.created_at FROM view_revs r WHERE r.view_id = v.id AND r.rev = v.rev), v.created_at) AS changed_at`;

const keptView = (r: Row): KeptView => ({
  ...{ id: String(r['id']), bot: String(r['bot']), space: String(r['space']) },
  ...{ threadId: String(r['thread_id']), cardId: String(r['card_id']) },
  ...{ name: String(r['name'] ?? r['title']), title: String(r['title']), rev: Number(r['rev']) },
  ...{ keptAt: Number(r['kept_at']), changedAt: Number(r['changed_at']) },
  places: { ...NOWHERE, ...(JSON.parse(String(r['places'])) as Partial<ViewPlaces>) },
  ...(r['removed_at'] === null ? {} : { removedAt: Number(r['removed_at']) }),
});

/** All that are kept, the one that was changed last first. `removedSince`: in their place those removed after that. */
export function keptViews(r: Reader, o: { bot?: string; removedSince?: number } = {}): KeptView[] {
  const { bot = null, removedSince = null } = o;
  return r
    .prepare(
      `SELECT ${COLUMNS} FROM views v WHERE v.kept_at IS NOT NULL AND (?1 IS NULL OR v.bot = ?1)
         AND iif(?2 IS NULL, v.removed_at IS NULL, v.removed_at > ?2) ORDER BY changed_at DESC, v.id DESC`,
    )
    .all([bot, removedSince])
    .map(keptView);
}

const keptOf = (r: Reader, id: string): KeptView | null => {
  const row = r.prepare(`SELECT ${COLUMNS} FROM views v WHERE v.id = ? AND v.kept_at IS NOT NULL`).get([id]);
  return row === undefined ? null : keptView(row);
};

const same = (a: string, b: string): boolean => fold(a) === fold(b);

/** A second opinion carries more than its lead. A bot can give an ordinary list the same title. */
function keptCard(t: Tx, whole: View, page: boolean): ReturnType<typeof cardOf> {
  const card = cardOf(whole, page);
  return whole.title === OPINION && whole.lead === 'both' && isOfCode(t, whole.id)
    ? { ...card, fallback: opinionFallback(whole) }
    : card;
}

/** The kept view of a bot with this name, which is what the owner calls it. */
export const keptAs = (r: Reader, o: { bot: string; space: string }, name: string): KeptView | null =>
  keptViews(r, { bot: o.bot }).find((v) => v.space === o.space && same(v.name, name.trim())) ?? null;

export class KeptViews {
  readonly #clock: Clock;
  readonly #rows: () => ViewRows;

  constructor(p: { clock: Clock; rows: () => ViewRows }) {
    this.#clock = p.clock;
    this.#rows = p.rows;
  }

  /** Keeps a view under this name or its title. One that is kept already gets the name, if there is one. */
  keep(t: Tx, view: StoredView, name?: string): KeptView {
    const was = keptOf(t, view.id);
    const others = keptViews(t, { bot: view.bot }).filter((v) => v.id !== view.id);
    const said = name === undefined ? undefined : t.clean(nameFrom(name), view.threadId);
    if (said !== undefined && others.some((v) => same(v.name, said)))
      throw new XinuError('conflict', 'another view of this bot has this name', { name: said });
    if (was !== null && said === undefined) return was;
    if (was === null) roomFor(others, MOST_OF_A_BOT);
    if (view.whole.free) roomForPage(t, view);
    t.prepare('UPDATE views SET name = ?, kept_at = coalesce(kept_at, ?) WHERE id = ?').run([
      ...[said ?? freeName(view.whole.title, others), this.#clock.now(), view.id],
    ]);
    if (was === null) learnFrom(t, view, this.#clock.now());
    return this.#told(t, view.id);
  }

  place(t: Tx, view: StoredView, to: Partial<ViewPlaces>): KeptView {
    const was = kept(t, view.id);
    if (to.home === true && !was.places.home) roomFor(onHome(t), MOST_ON_HOME);
    this.#places(t, view.id, { ...was.places, ...to });
    return this.#told(t, view.id);
  }

  /** Hides it everywhere. It can be brought back until the sweep takes it. */
  remove(t: Tx, view: StoredView): KeptView {
    const { keptAt } = kept(t, view.id);
    const now = this.#clock.now();
    if (now - keptAt < AT_ONCE_MS) unlearn(t, view.id);
    t.prepare('UPDATE views SET removed_at = ? WHERE id = ?').run([now, view.id]);
    // A snapshot includes open cards even when the view is gone. Keep the pointer, drop its words.
    const card = viewCard(t, view);
    if (card !== null) t.updateCard(view.cardId, { body: card.body });
    t.append({ type: 'view.kept', threadId: view.threadId, payload: { viewId: view.id } });
    return kept(t, view.id);
  }

  /** As it was, but for its place on Home when others have taken all of them, and for its name when another has it. */
  restore(t: Tx, id: string): KeptView {
    const was = this.removed(t, id);
    if (was === null) throw new XinuError('not_found', 'no such view');
    const others = keptViews(t, { bot: was.bot });
    roomFor(others, MOST_OF_A_BOT);
    if (t.prepare("SELECT 1 FROM views WHERE id=? AND json_type(body,'$.free')='object'").get([id]))
      roomForPage(t, was);
    t.prepare('UPDATE views SET removed_at = NULL, name = ? WHERE id = ?').run([
      freeName(was.name, others),
      id,
    ]);
    if (was.places.home && onHome(t).length > MOST_ON_HOME)
      this.#places(t, id, { ...was.places, home: false });
    const card = viewCard(t, was);
    if (card !== null) {
      const view = readView(t, id);
      if (view === null) throw new XinuError('not_found', 'no such view');
      // Source rows may have changed since the card was made.
      t.updateCard(was.cardId, { ...keptCard(t, view.whole, card.body.page === true), labels: view.labels });
    }
    return this.#told(t, id);
  }

  /** One that can still be brought back. */
  removed(r: Reader, id: string): KeptView | null {
    const view = keptOf(r, id);
    return view?.removedAt === undefined || view.removedAt <= this.#clock.now() - REMOVED_MS ? null : view;
  }

  list(r: Reader, o: { bot?: string; removed?: boolean }): KeptView[] {
    const bot = o.bot === undefined ? {} : { bot: o.bot };
    return keptViews(r, o.removed === true ? { ...bot, removedSince: this.#clock.now() - REMOVED_MS } : bot);
  }

  /** An earlier revision is the newest again. What was recorded in its rows meanwhile stays as it is (rule 35). */
  bringBack(t: Tx, view: StoredView, rev: number): number {
    const at = readRevision(t, view.id, rev);
    if (at === null) throw new XinuError('not_found', 'no such revision');
    if (rev === view.rev) throw new XinuError('conflict', 'this revision stands already', { rev });
    const now = this.next(t, view, at.whole, `Brought back version ${rev}.`);
    if (view.keptAt !== null) learnFrom(t, view, this.#clock.now());
    return now;
  }

  /** The page becomes what the card shows, and the rest stands behind one pill. No model is asked (rule 36). */
  simpler(t: Tx, view: StoredView): number {
    const { whole } = view;
    if (whole.simple === true || cardBlocks(shown(whole)).length >= shown(whole).blocks.length)
      throw new XinuError('conflict', 'it is as simple as it gets', { rev: view.rev });
    unlearn(t, view.id);
    return this.next(t, view, { ...whole, simple: true }, 'Made simpler.');
  }

  /** The owner's own step to another body: the next revision, and the card that shows it. */
  next(t: Tx, view: StoredView, body: View, change?: string): number {
    const whole = { ...body, rev: view.rev + 1 };
    const page = askedAsPage(t, view);
    if (page !== null) t.updateCard(view.cardId, keptCard(t, whole, page));
    const { labels, untrusted } = view;
    const line = change === undefined ? {} : { change };
    this.#rows().next(t, view, whole, { by: 'owner', labels, untrusted, ...line });
    return whole.rev;
  }

  /** Each night: what was removed 30 days ago, and the old revisions of what is kept. */
  sweep(tx: <T>(fn: (t: Tx) => T) => T): void {
    const now = this.#clock.now();
    const gone = tx((t) =>
      t
        .prepare('SELECT id FROM views WHERE kept_at IS NOT NULL AND removed_at <= ?')
        .all([now - REMOVED_MS])
        .map((r) => String(r['id'])),
    );
    for (const id of gone) tx((t) => this.#rows().delete(t, id));
    tx((t) => {
      const old = t
        .prepare(
          `SELECT r.view_id AS id, max(r.rev) AS rev FROM view_revs r JOIN views v ON v.id = r.view_id
           WHERE v.kept_at IS NOT NULL AND r.rev < v.rev AND r.created_at <= ? GROUP BY r.view_id`,
        )
        .all([now - REVISION_MS]);
      for (const r of old) this.#rows().prune(t, String(r['id']), Number(r['rev']));
    });
  }

  #places(t: Tx, id: string, places: ViewPlaces): void {
    t.prepare('UPDATE views SET places = ? WHERE id = ?').run([JSON.stringify(places), id]);
  }

  #told(t: Tx, id: string): KeptView {
    const view = kept(t, id);
    t.append({
      type: 'view.kept',
      threadId: view.threadId,
      payload: { viewId: id, view: { ...view, places: { ...view.places } } },
    });
    return view;
  }
}

export const revisionsOf = (r: Reader, id: string): ViewRevision[] =>
  r
    .prepare('SELECT rev, by, change, created_at AS at FROM view_revs WHERE view_id = ? ORDER BY rev DESC')
    .all([id])
    .map((x) => ({
      ...{ rev: Number(x['rev']), at: Number(x['at']), by: x['by'] as ViewRevision['by'] },
      line: String(x['change']),
    }));

function kept(r: Reader, id: string): KeptView {
  const view = keptOf(r, id);
  if (view === null) throw new XinuError('conflict', 'this view is not kept');
  return view;
}

const onHome = (r: Reader): KeptView[] => keptViews(r).filter((v) => v.places.home);

/** One more has room, or the answer names the one that nothing has happened to for the longest. */
function roomFor(there: readonly KeptView[], most: number): void {
  const first = there.at(-1);
  if (there.length < most || first === undefined) return;
  throw new XinuError('conflict', `there is room for ${most}; remove one first`, {
    ...{ most, first: { id: first.id, name: first.name } },
  });
}

function nameFrom(given: string): string {
  const name = shortened(cleaned(given, false)?.trim() ?? '', NAME_LENGTH);
  if (name === '') throw new XinuError('invalid_argument', 'a kept view has a name');
  return name;
}

/** The name, or with a number behind it when another view of the bot has it. */
function freeName(name: string, others: readonly KeptView[]): string {
  for (let n = 1; ; n++) {
    const end = n === 1 ? '' : ` ${n}`;
    const next = `${shortened(name, NAME_LENGTH - end.length)}${end}`;
    if (!others.some((v) => same(v.name, next))) return next;
  }
}
