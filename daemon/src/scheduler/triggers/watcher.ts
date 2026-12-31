import type { Json } from '@xinu/proto';
import { setMeta } from '../../bots/home-log.ts';
import { othersFirst, withDeadline } from '../../clock.ts';
import { noteBehind } from '../../engine/behind.ts';
import { defineFaultPoints, fault } from '../../engine/fault.ts';
import { isClosedSpace } from '../../engine/registry.ts';
import { type Reader, isPaused, meta } from '../../engine/rows.ts';
import { Wakes } from '../../engine/wakes.ts';
import { XinuError } from '../../errors.ts';
import type { EventRow, Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { type Automation, accountOf } from '../automation.ts';
import type { Fire, TriggerHost } from '../module.ts';
import { type Refusal, isBotThere, judge } from '../right.ts';
import { type Stored, findAutomation } from '../rows.ts';
import { leadsBack } from './chain.ts';
import {
  isWithoutAccount,
  labelsFrom,
  leavesOf,
  nextLook,
  prefixOf,
  requireSource,
  watchOf,
} from './kinds.ts';
import {
  type FoundFiring,
  type Look,
  type SourceName,
  type TriggerSource,
  type Watch,
  findBehindKey,
  findSource,
} from './port.ts';
import { type Watched, findWatched, patchWatched, placeOf, placesOf, watching, withoutTime } from './rows.ts';

FAULT: defineFaultPoints('triggers', ['before_watch_move', 'amid_watch_move', 'after_watch_move']);

const MINUTE = 60_000;
/** The clock of the host may jump, and a sleep stops every timer, so it is looked at this often while anything waits. */
const LOOK_AGAIN_MS = MINUTE;
const LOOK_MS = MINUTE;
const AT_ONCE = 4;
/** So many firings are written in one transaction. */
const AT_A_TIME = 100;
const RETRY_MS = 5000;
/** After a look that failed the next one waits, twice as long each time. */
const BACK_MS = 5 * MINUTE;
/** What comes while a source is out of order is found within this time once it works again. */
const LONGEST_BACK_MS = 60 * MINUTE;
/** One that is not as the owner allowed it is judged again so often. */
const REFUSED_MS = 15 * MINUTE;
const TOLD_AT = 3;
const SOURCE_SAYS = 'automation_source';
const WELL = 'automation_source_well';
/** Holds the arming whose trouble the owner has been told of, until it works again. */
const downKey = (w: Watched): string => `source_down:${placeOf(w)}`;
/** What changes whether, or at what, somebody looks. */
const WAKES_IT = new Set([
  ...['automation.changed', 'bot.changed', 'mandate.changed', 'device.changed'],
  ...['system.paused', 'system.resumed'],
]);

/** A watch as it may be looked at now. */
interface Ready {
  s: Stored;
  a: Automation;
  w: Watch;
  name: SourceName;
  source: TriggerSource;
}
type Judged =
  | ({ is: 'ready' } & Ready)
  /** Nothing to do now: whatever ends that wakes it. */
  | { is: 'waits' }
  | { is: 'refused'; s: Stored; why: Refusal; digest?: string }
  | { is: 'held'; s: Stored; account: string }
  | { is: 'failed'; s: Stored; error: unknown };

/**
 * Asks every source at its time. Nothing is remembered between two looks but what stands in `watches`, so a crash loses
 * and doubles nothing. While nothing is watched it sleeps.
 */
export class Watcher {
  readonly #host: () => TriggerHost;
  readonly #refresh: (() => Promise<void>) | undefined;
  readonly #fire: () => Fire;
  readonly #wakes: Wakes;
  readonly #work = new Map<string, { abort: AbortController; ended: Promise<void> }>();
  /** Those whose source has said that something is new. */
  readonly #told = new Set<string>();
  /** Those of which not even the failure could be written: not before this time. */
  readonly #rests = new Map<string, number>();
  #open = false;
  #looking = false;
  #unhook: () => void = () => undefined;

  constructor(
    clock: ConstructorParameters<typeof Wakes>[0],
    o: { host: () => TriggerHost; fire: () => Fire; refresh?: () => Promise<void> },
  ) {
    this.#host = o.host;
    this.#refresh = o.refresh;
    this.#fire = o.fire;
    this.#wakes = new Wakes(clock, {
      error: (...a) =>
        this.#host()
          .p.log()
          .error(...a),
    });
  }

  begin(): void {
    const store = this.#host().p.store();
    this.#unhook = store.onCommit((events) => this.#saw(events));
    this.#open = true;
    // What was said to a process that is gone is asked for once.
    for (const place of store.readTx(withoutTime)) this.#told.add(place);
    this.look();
  }
  async close(): Promise<void> {
    this.#open = false;
    this.#unhook();
    this.#wakes.close();
    this.#stopAll();
    await Promise.all([...this.#work.values()].map((x) => x.ended));
  }
  #stopAll(): void {
    for (const x of this.#work.values()) x.abort.abort();
  }
  #saw(events: readonly EventRow[]): void {
    if (events.some((e) => e.type === 'system.paused')) this.#stopAll();
    if (events.some((e) => e.type === 'device.changed')) this.changed('time');
    if (events.some((e) => WAKES_IT.has(e.type))) this.look();
  }

  changed(source: SourceName): void {
    if (!this.#open) return;
    // After the transaction in which this may be called.
    queueMicrotask(() => {
      if (!this.#open) return;
      const places = this.#host()
        .p.store()
        .readTx((r) => placesOf(r, source));
      if (places.length === 0) return;
      for (const place of places) this.#told.add(place);
      this.look();
    });
  }

  look(): void {
    if (!this.#open || this.#looking) return;
    this.#looking = true;
    queueMicrotask(() => {
      this.#looking = false;
      try {
        this.#look();
      } catch (e) {
        const { log, clock } = this.#host().p;
        log().error('triggers.pass', e);
        this.#wakes.set('next', clock.now() + RETRY_MS, () => this.look());
      }
    });
  }

  #look(): void {
    if (!this.#open) return;
    const { p } = this.#host();
    const now = p.clock.now();
    const waiting = p
      .store()
      .readTx((r) =>
        isPaused(r) ? [] : watching(r).filter((w) => !isClosedSpace(w.space) && isBotThere(p, r, w)),
      );
    let next = Infinity;
    for (const w of waiting) {
      const place = placeOf(w);
      // One whose source is not here waits for it. That is no failure, and it goes on from its state then.
      if (this.#work.has(place) || findSource(w.source) === null) continue;
      const wanted = this.#told.has(place) ? now : (w.nextAt ?? Infinity);
      const at = Math.max(wanted, this.#rests.get(place) ?? 0);
      if (at > now) next = Math.min(next, at);
      // The end of one that is at work comes by here again.
      else if (this.#work.size < AT_ONCE) this.#start(w);
    }
    this.#wakes.set('next', next === Infinity ? null : Math.min(next, now + LOOK_AGAIN_MS), () =>
      this.look(),
    );
  }

  #start(w: Watched): void {
    const place = placeOf(w);
    const { p } = this.#host();
    const abort = new AbortController();
    this.#told.delete(place);
    this.#rests.delete(place);
    const ended = this.#one(w, abort.signal)
      .catch((e: unknown) => {
        p.log().error('triggers.look', e, { watch: place });
        this.#rests.set(place, p.clock.now() + RETRY_MS);
      })
      .finally(() => {
        this.#work.delete(place);
        this.look();
      });
    this.#work.set(place, { abort, ended });
  }

  // -- One look

  async #one(row: Watched, signal: AbortSignal): Promise<void> {
    const { p } = this.#host();
    const store = p.store();
    if (row.source === 'file' || row.source === 'event:file') await this.#refresh?.();
    if (signal.aborted) return;
    const x = store.readTx((r) => this.#judged(r, row));
    if (x.is !== 'ready') return store.tx((t) => this.#not(t, row, x));
    const { source, w } = x;
    if (row.state === null && source.begin !== undefined)
      return store.tx((t) => this.#moved(t, row, { firings: [], state: source.begin?.(t, w) ?? null }));
    let found: Look;
    try {
      const state = row.state === null ? null : (JSON.parse(row.state) as Json);
      // Nobody waits for it any more, so what it still does with the sign-in that it was lent ends as well.
      const over = new AbortController();
      const late = () => {
        over.abort();
        return new XinuError('timeout', 'its source took too long', { reason: 'timeout' });
      };
      const work = source.poll(w, state, AbortSignal.any([signal, over.signal]));
      found = await withDeadline(p.clock, LOOK_MS, stopped(work, signal), late);
    } catch (error) {
      if (signal.aborted) return;
      p.log().error('triggers.source', error, { watch: placeOf(row), source: row.source });
      return store.tx((t) => {
        const now = this.#judged(t, row);
        this.#not(t, row, now.is === 'ready' ? { is: 'failed', s: now.s, error } : now);
      });
    }
    if (signal.aborted) return;
    FAULT: fault('before_watch_move');
    await this.#take(row, found, signal);
    FAULT: fault('after_watch_move');
  }
  /**
   * Many firings are written in pieces, so that nobody else has to wait for all of them. The state comes with the last one:
   * whatever ends this in between is made up for by the next look, and what is there already starts nothing twice.
   */
  async #take(row: Watched, found: Look, signal: AbortSignal): Promise<void> {
    const store = this.#host().p.store();
    const { firings } = found;
    let at = 0;
    for (; firings.length - at > AT_A_TIME; at += AT_A_TIME) {
      if (!store.tx((t) => this.#started(t, row, firings.slice(at, at + AT_A_TIME)))) return;
      await othersFirst();
      if (signal.aborted) return;
    }
    store.tx((t) => this.#moved(t, row, { ...found, firings: firings.slice(at) }));
  }

  /** Whether it may be looked at: the same question as before every start of the work itself (rules 4, 34, 36 and 43). */
  #judged(r: Reader, row: Watched): Judged {
    const { p } = this.#host();
    const there = findWatched(r, row);
    const s = findAutomation(r, row);
    if (s === null || there?.arming !== row.arming || there.state !== row.state) return { is: 'waits' };
    if (isPaused(r) || isClosedSpace(s.space)) return { is: 'waits' };
    const j = judge(p, r, s);
    if (!j.ok)
      return { is: 'refused', s, why: j.why, ...(j.digest === undefined ? {} : { digest: j.digest }) };
    const trigger = leavesOf(j.a.trigger)[row.member];
    if (trigger === undefined) return { is: 'failed', s, error: new Error('nothing stands there to watch') };
    const w = watchOf(row, j.a, row.member, trigger);
    const account = accountOf(trigger);
    if (account !== null && isWithoutAccount(r, w)) return { is: 'held', s, account };
    try {
      return { is: 'ready', s, a: j.a, w, ...requireSource(r, w) };
    } catch (error) {
      return { is: 'failed', s, error };
    }
  }

  #not(t: Tx, row: Watched, x: Exclude<Judged, { is: 'ready' }>): void {
    const { holds, outcomes, p } = this.#host();
    const now = p.clock.now();
    if (x.is === 'refused') {
      outcomes.refused(t, x.s, x.why, x.digest);
      // Its place stays, so what comes meanwhile is found once it may go on.
      patchWatched(t, row, { nextAt: now + REFUSED_MS, failures: row.failures });
    } else if (x.is === 'held') {
      // Once the connection works again it is asked at once.
      patchWatched(t, row, { nextAt: now, failures: row.failures });
      holds.add(t, x.s, `account:${x.account}`);
    } else if (x.is === 'failed') this.#failed(t, row, x.s, x.error);
  }

  /** The state and all that was found, in one transaction (rule 33). */
  #moved(t: Tx, row: Watched, { firings, state, more, tells = [] }: Look): void {
    const x = this.#started(t, row, firings);
    if (x === null) return;
    // Such a line names what its source has read.
    const from = labelsFrom(x.name, x.w, NONE);
    const { holds, p } = this.#host();
    for (const text of tells) holds.tell(t, x.s, SOURCE_SAYS, text, undefined, from);
    FAULT: fault('amid_watch_move');
    const now = p.clock.now();
    const down = meta(t, downKey(row));
    if (down !== null) setMeta(t, downKey(row), null, now);
    if (down === row.arming)
      holds.tell(t, x.s, WELL, `“${x.a.name}” can look at what starts it again, and goes on as before.`);
    patchWatched(t, row, {
      ...{ state, failures: 0 },
      nextAt: more === true ? now : nextLook(x.source, x.w, state, now),
    });
  }
  /** Null: it may not be looked at any more, and that is written down. */
  #started(t: Tx, row: Watched, firings: readonly FoundFiring[]): Ready | null {
    const x = this.#judged(t, row);
    // The answer of a look that took so long that it does not count any more is dropped, and found again.
    if (x.is !== 'ready') {
      this.#not(t, row, x);
      // Only its state is another one: something was learned meanwhile. So it is looked at again, and at once.
      const there = findWatched(t, row);
      if (there?.arming === row.arming && there.state !== row.state) this.#told.add(placeOf(row));
      return null;
    }
    const { a, w, name } = x;
    const prefix = prefixOf(a.trigger, w.member);
    for (const { byRun = [], mayNot, ...f } of firings) {
      const runs = typeof byRun === 'function' ? byRun(t) : [byRun].flat();
      const isChain = runs.some((run) => leadsBack(t, w, run));
      const over = isChain ? 'chain' : (f.over ?? mayNot?.(t) ?? null);
      // The key of a file says nothing of the run that wrote it, and what this starts may write into another file.
      if (runs.length > 0 && findBehindKey(f.key) === null)
        noteBehind(t, f.key, runs, this.#host().p.clock.now());
      this.#fire()(t, w, {
        ...f,
        ...{ key: `${prefix}${f.key}`, labels: labelsFrom(name, w, f.labels) },
        ...(over === null ? {} : { over }),
      });
    }
    return x;
  }

  #failed(t: Tx, row: Watched, s: Stored, error: unknown): void {
    const { holds, p } = this.#host();
    const now = p.clock.now();
    // Without a network nobody can look, and nothing is wrong with the source.
    if (error instanceof XinuError && error.details?.['reason'] === 'offline') {
      if (error.details['host'] === true) {
        if (row.failures === 0)
          holds.tell(
            t,
            s,
            SOURCE_SAYS,
            `“${holds.nameOf(t, s) ?? s.slug}” is waiting for Xinu Host. It will keep checking the folder.`,
          );
        return patchWatched(t, row, { nextAt: now + BACK_MS, failures: 1 });
      }
      // A Slack workspace can be unreachable even while the rest of the network works.
      // Let Health show persistent trouble without putting the automation on hold.
      const failures = row.source === 'message:slack' ? Math.min(TOLD_AT, row.failures + 1) : row.failures;
      return patchWatched(t, row, { nextAt: now + BACK_MS, failures });
    }
    const failures = row.failures + 1;
    // However long it lasts, it goes on by itself (R-707).
    const back = Math.min(BACK_MS * 2 ** Math.min(failures - 1, 10), LONGEST_BACK_MS);
    patchWatched(t, row, { nextAt: now + back, failures });
    if (failures < TOLD_AT || meta(t, downKey(row)) === row.arming) return;
    setMeta(t, downKey(row), row.arming, now);
    holds.tell(
      ...([t, s, 'automation_failed'] as const),
      `“${holds.nameOf(t, s) ?? s.slug}” cannot look at what starts it. It goes on trying by itself, and you hear when it works again.`,
    );
  }
}

/** Ends with the signal, whether the source heeds it or not. */
function stopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const { promise, reject } = Promise.withResolvers<never>();
  const stop = (): void => reject(new XinuError('timeout', 'it was stopped', { reason: 'cancelled' }));
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  return Promise.race([work, promise]).finally(() => signal.removeEventListener('abort', stop));
}
