import { extras } from './bundle.ts';
import type { Block, Json, JsonObject, Labels, Source, View } from '@xinu/proto';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Host } from '../host.ts';
import type { EventRow, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { resultsOf } from './agree.ts';
import { asSent, difference, sameView, standsOut } from './change.ts';
import { checkView } from './check.ts';
import { DRAWN, shown } from './compose.ts';
import { nameOf } from './operations.ts';
import { filesOf } from './pictures.ts';
import { closedIn, readSources } from './read-sources.ts';
import { type Composed, readyViews } from './ready.ts';
import { isWorked, leansOn } from './rows.ts';
import { viewSources } from './source-registry.ts';
import { type StoredView, type ViewRows, readView } from './store.ts';

/**
 * Views that stand on sources are drawn anew from them, by code and without a model (R-411, R-620). A change in a source
 * tells the apps once and reads nothing. The rows are read when somebody looks, so a view that nobody opens costs one
 * event, however often its source changes. There is no timer.
 */

/** Of a view that was looked at: the sources that could not be read, so that it stands as it was (R-621). */
export interface Looked {
  unread: string[];
  /** Those of them that the bot of the view may read no more. The owner sees what was read; no bot does. */
  closed: string[];
}
interface Read {
  whole: View;
  labels: Labels;
}

const ALL_READ: Looked = { unread: [], closed: [] };
/** A file that takes longer than this is not waited for: the view stands as it was. */
const READ_MS = 8_000;
/** A view that is the same is written again for its age alone when it is this much older. */
const AGE_MS = 60_000;

export class LiveViews {
  readonly #p: { host: () => Host; rows: () => ViewRows };
  /** The revision that the apps were told of and nobody has read yet. Until then they are not told again. */
  readonly #told = new Map<string, number>();
  /** How often a source of a view has changed, to notice what came while the view was being read. */
  readonly #changes = new Map<string, number>();
  /** Those that could not be read. Only the next look tries again, no change of a source does. */
  readonly #shut = new Set<string>();
  readonly #looks = new Map<string, Promise<Looked>>();

  constructor(p: { host: () => Host; rows: () => ViewRows }) {
    this.#p = p;
  }

  /** After each commit. What it writes comes after that commit and never inside it. */
  saw(events: readonly EventRow[]): void {
    const about = events.filter((e) => sourcesOn(e.type).length > 0);
    if (about.length === 0) return;
    queueMicrotask(() => {
      const { store, log } = this.#p.host();
      try {
        const touched = store.readTx((r) => standing(r).filter((v) => isTouched(v, about)));
        if (touched.length > 0) store.tx((t) => this.#tell(t, touched, about));
      } catch (e) {
        log.error('views.live', e);
      }
    });
  }

  #tell(t: Tx, touched: readonly Standing[], about: readonly EventRow[]): void {
    for (const v of touched) {
      this.#changes.set(v.id, (this.#changes.get(v.id) ?? 0) + 1);
      const view = this.#shut.has(v.id) ? null : readView(t, v.id);
      if (view === null || (this.#told.get(v.id) ?? 0) > view.rev) continue;
      const ids = touchedIn(v, about);
      this.#announce(
        t,
        view,
        view.rev + 1,
        view.whole.blocks.filter((b) => leansOn(b, ids)).map((b) => b.id),
      );
      this.#told.set(v.id, view.rev + 1);
    }
  }

  #announce(t: Tx, { id, threadId }: StoredView, rev: number, blocks: string[]): void {
    t.append({ type: 'view.changed', threadId, payload: { viewId: id, rev, blocks, data: true } });
  }

  /** Draws the view anew before somebody gets it. Two who look at once share one reading. */
  look(id: string): Promise<Looked> {
    const there = this.#looks.get(id);
    if (there !== undefined) return there;
    const look = this.#look(id).finally(() => this.#looks.delete(id));
    this.#looks.set(id, look);
    return look;
  }

  async #look(id: string): Promise<Looked> {
    const { store, log } = this.#p.host();
    const before = store.readTx((r) => readView(r, id));
    if (before === null) return ALL_READ;
    const { sources = [], ready } = before.whole;
    if (sources.length === 0 && ready === undefined) return ALL_READ;
    const seen = this.#changes.get(id);
    let made: Composed | undefined;
    try {
      // A newly composed source can fail before it ever appears in the stored view.
      const part = ready === undefined ? undefined : readyViews.get(ready);
      if (part !== undefined) made = store.readTx((r) => part.make(r, before));
      const read = await this.#read(before, made);
      if (!('unread' in read)) {
        store.tx((t) => this.#put(t, before, read, seen));
        this.#shut.delete(id);
        return ALL_READ;
      }
      this.#stands(id);
      return read;
    } catch (e) {
      // Whoever looks gets the view as it stood, and which of its sources are to blame is not known.
      log.error('views.live', e);
      this.#stands(id);
      const now = (made?.view as unknown as View | undefined)?.sources ?? sources;
      return { unread: now.map((s) => s.id), closed: [] };
    }
  }

  #stands(id: string): void {
    this.#shut.add(id);
    this.#told.delete(id);
  }

  /** All of it, or nothing: a view with new rows in one part and old ones in another says what never was (R-621). */
  async #read(before: StoredView, made: Composed | undefined): Promise<Read | Looked> {
    const { bot, space, threadId, whole: was } = before;
    const h = this.#p.host();
    const { clock, store, log } = h;
    const composed = made?.view as unknown as View | undefined;
    const view = composed ?? was;
    const { sources = [] } = view;
    const row = store.readTx((r) => r.prepare('SELECT run_id FROM cards WHERE id = ?').get([before.cardId]));
    const runId = typeof row?.['run_id'] === 'string' ? row['run_id'] : '';
    const late = new AbortController();
    const timer = clock.setTimer(READ_MS, () => late.abort());
    const call = { runId, bot, space, threadId, clock, signal: late.signal, blobs: h.port('blobs') };
    const { answers, labels: fromSources } = await readSources(h, view as unknown as Json, call, {
      again: true,
    }).finally(() => timer.cancel());
    const labels = made?.labels === undefined ? fromSources : unionLabels(fromSources, made.labels);
    const unread = sources.flatMap(({ id }) => {
      const got = answers.get(id) ?? null;
      return got === null || 'refused' in got ? [id] : [];
    });
    if (unread.length > 0) return { unread, closed: closedIn(answers) };
    const now = clock.now();
    const held = new Set([...filesOf(was), ...(made?.pictures ?? [])]);
    const around = store.readTx((r) => ({ zone: ownerZone(r), name: nameOf(h, r, bot) }));
    const { whole, faults } = checkView(asSent(view), {
      ...{ id: before.id, rev: before.rev, last: false, by: 'bot', bot: { id: bot, name: around.name } },
      ...{ now, zone: around.zone, today: dayOf(now, around.zone).name, drawn: DRAWN },
      untrusted: before.untrusted || labels.untrusted,
      picture: (blob) => held.has(blob),
      rows: ({ id }) => answers.get(id) ?? null,
      ...(composed === undefined ? { out: standsOut(was), stood: resultsOf(was) } : {}),
      ...(made?.steps === undefined ? {} : { steps: made.steps }),
      asked: () => true,
    });
    if (whole === undefined) {
      // Such as a field that the tracker has no more.
      const [fault] = faults;
      log.info('views.live', { view: before.id, code: fault?.code ?? '' });
      return { unread: atFault(view, sources, fault?.path ?? ''), closed: [] };
    }
    const { simple, ready } = was;
    // Keep an empty ready page in views_with_sources so its first new row still reaches an open app.
    const byCode = {
      ...(simple === undefined ? {} : { simple }),
      ...(ready === undefined ? {} : { ready, sources: whole.sources ?? [] }),
    };
    // What the bot gave itself is as old as it was.
    const typed = composed === undefined && was.blocks.some(isTyped) ? (was.asOf ?? now) : now;
    const asOf = Math.min(whole.asOf ?? now, typed, made?.asOf ?? now);
    return { labels, whole: { ...whole, asOf, ...byCode, ...extras(was) } };
  }

  #put(t: Tx, before: StoredView, { whole: read, labels }: Read, seen: number | undefined): void {
    const { id, rev } = before;
    const now = readView(t, id);
    if (now === null) return;
    const told = this.#told.get(id) ?? 0;
    let isOld = this.#changes.get(id) !== seen;
    let stands = now.rev;
    // One that the bot or the owner has changed meanwhile stays; its next reader finds the newest rows.
    if (now.rev === rev) {
      // A purge took words out of it under the same revision. What was read may bring them back, so it is dropped.
      if (JSON.stringify(now.whole) === JSON.stringify(before.whole))
        stands = this.#write(t, before, { whole: read, labels }, told);
      else isOld = true;
    }
    if (!isOld) {
      if (told <= stands) this.#told.delete(id);
      return;
    }
    // What was read may be old already, so the apps read it once more.
    this.#announce(t, now, stands + 1, []);
    this.#told.set(id, stands + 1);
  }

  /** Gives the revision that stands then: the one that the apps were told of, else the next one where anything is new. */
  #write(t: Tx, before: StoredView, { whole: read, labels }: Read, told: number): number {
    const { rev } = before;
    const stands = told > rev ? told : sameView(before.whole, read) ? rev : rev + 1;
    const isOlder = (read.asOf ?? 0) - (before.whole.asOf ?? 0) >= AGE_MS;
    const marks = (l: Labels): string => JSON.stringify(unionLabels(before.labels, l));
    const whole = { ...read, rev: stands };
    if (stands > rev || isOlder || marks(labels) !== marks(before.labels))
      this.#p.rows().redraw(t, before, whole, { labels, untrusted: labels.untrusted });
    if (stands > rev && stands !== told)
      this.#announce(t, before, stands, difference(shown(before.whole), shown(whole)).blocks);
    return stands;
  }
}

type Reader = Pick<Tx, 'prepare'>;
interface Standing {
  id: string;
  bot: string;
  space: string;
  sources: Source[];
  ready: string | null;
}

/** Every view that names a source. The condition is that of the index, word for word. */
const standing = (r: Reader): Standing[] =>
  r
    .prepare(
      `SELECT id, bot, space, json_extract(body, '$.sources') AS sources,
         json_extract(body, '$.ready') AS ready FROM views
       WHERE json_type(body, '$.sources') IS NOT NULL AND removed_at IS NULL`,
    )
    .all()
    .map((v) => ({
      ...{ id: String(v['id']), bot: String(v['bot']), space: String(v['space']) },
      sources: JSON.parse(String(v['sources'])) as Source[],
      ready: v['ready'] === null ? null : String(v['ready']),
    }));

const sourcesOn = (type: EventRow['type']): string[] =>
  viewSources.keys().filter((name) => viewSources.get(name)?.changedOn.includes(type));

/** Rows of a source of it have changed, or of anything else that the part which composes it looks at. */
const isTouched = (v: Standing, events: readonly EventRow[]): boolean =>
  touchedIn(v, events).size > 0 ||
  (v.ready !== null && events.some((e) => readyViews.get(v.ready ?? '')?.touches(e, v) === true));

/** The ids of the sources of a view whose rows one of the events is about. */
const touchedIn = (v: Standing, events: readonly EventRow[]): ReadonlySet<string> =>
  new Set(
    v.sources
      .filter(({ name, query }) => {
        const source = viewSources.get(name);
        return events.some(
          (e) =>
            source?.changedOn.includes(e.type) === true &&
            source.touches?.(query ?? {}, e.payload as unknown as JsonObject, v) !== false,
        );
      })
      .map((s) => s.id),
  );

/** The source behind the block that a fault names, or all of them where it names none. */
function atFault(view: View, sources: readonly Source[], path: string): string[] {
  const block = view.blocks.find((b) => path === `blocks.${b.id}` || path.startsWith(`blocks.${b.id}.`));
  const ids = sources.map((s) => s.id);
  const own = ids.filter((id) => leansOn(block, new Set([id])));
  return own.length > 0 ? own : ids;
}

/** Kinds that no source fills. */
const TYPED: ReadonlySet<Block['type']> = new Set(['timeline', 'board', 'map', 'tree', 'drawing', 'media']);

/** Whether a block holds data that the bot gave and no source did. */
function isTyped(b: Block): boolean {
  if (b.type === 'list' || b.type === 'table') return b.source === undefined;
  if (b.type === 'stat') return !isWorked(b.value);
  if (b.type === 'chart' || b.type === 'calendar') return b.rows === undefined;
  return TYPED.has(b.type);
}
