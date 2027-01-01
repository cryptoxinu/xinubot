import { NOT_ALONE } from '../../browser/code-sites.ts';
import type { Browser } from '../../browser/service.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import type { Snapshot } from '../../browser/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ToolContext } from '../../tools/types.ts';
import { CASH, type Offer, POINTS, TOTAL } from '../compare/offer.ts';
import { dropOffers, offersOf, putOffers } from '../compare/store.ts';
import { siteKey } from '../../policy/named-sites.ts';
import type { AtSite, SiteSteps, Way } from '../learned/book.ts';
import { areSame, isSameWay, stepsOf, traceOf } from '../learned/build.ts';
import {
  CHANGED_PAGE,
  Met,
  type ReadByCode,
  type Replayed,
  type WholePage,
  replay,
} from '../learned/replay.ts';
import type { Desk, Work } from './desk.ts';

/** So long code tries out whether it can go a way by itself, while the model waits for its answer. */
export const PROOF_MS = 45_000;
/** What a model may cost from when the learned steps have led nowhere until the place is read (rule 86). */
const REPAIR_MICRO = 250_000;
/** What an act says of a page that is not as it was. Any other error is of the site or of the run. */
const CHANGED = new Set([
  'stale_reference',
  'invalid_argument',
  'tool_failed',
  'not_found',
  'policy_blocked',
]);

/** The page is another one, or leads to where this way may not go. */
const isNoWay = (e: unknown): boolean =>
  e instanceof XinuError && (e.code === 'policy_blocked' || e.details?.['reason'] === CHANGED_PAGE);

/** Another page was there, which says nothing of this one. */
const isBeside = (e: XinuError): boolean => e.details?.['reason'] === NOT_ALONE;

export interface ByCodeParts {
  clock: Clock;
  store: () => Store;
  blobs: () => BlobStore;
  browser: () => Browser;
  desk: Desk;
  steps: SiteSteps;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  whole: (tab: OpenTab, signal: AbortSignal) => Promise<WholePage>;
  /** The page as it is now, as the proof of its rows. */
  capture: (tab: OpenTab) => Promise<string | undefined>;
  offers: (at: AtSite, tab: OpenTab, found: ReadByCode & { capture?: string }) => Offer[];
  failed: (what: string, e: unknown) => void;
}
export type Taken =
  /** Code has read the place, and it is done. */
  | { is: 'read'; offers: Offer[] }
  /** The site lets nobody on, or asks for a person. */
  | { is: 'met'; page: Snapshot }
  /** Code has searched the way that the owner has shown, and what stands there now is for the model to read. */
  | { is: 'led'; page: Snapshot; note: string }
  /** The page is another one than when the steps were learned, or code could not go them now. It stands at its front again. */
  | { is: 'changed'; page: Snapshot; note: string };

const spentIn = (r: Reader, runId: string): number =>
  Number(r.prepare('SELECT spent_micro FROM runs WHERE id = ?').get([runId])?.['spent_micro'] ?? 0);

/**
 * What code does at a place without a model: it goes the way that was learned, and proves a new one (R-381). Both only as
 * a guest: where the owner is signed in the browser keeps no page to one origin, so a model looks there each time.
 */
export class ByCode {
  readonly #p: ByCodeParts;

  constructor(p: ByCodeParts) {
    this.#p = p;
  }

  /** Null: there is nothing that code may do there by itself. `isAtFront`: its page was opened just now. */
  async take(w: Work, at: AtSite, tab: OpenTab, ctx: ToolContext, isAtFront: boolean): Promise<Taken | null> {
    if (tab.as !== 'public') return null;
    const { store, steps, browser } = this.#p;
    const learned = store().readTx((r) => steps.usable(r, at));
    if (w.isTaken === true) return null;
    if (learned === null) return this.#leads(w, at, tab, ctx, isAtFront);
    // Another page is open in this run. That says nothing of the steps, so they stay good.
    if (!browser().isAloneAt(tab, at.source.origin)) return null;
    w.isTaken = true;
    const { signal } = ctx;
    const front = `${at.source.origin}/`;
    try {
      if (!isAtFront) await browser().visit(tab, front, { signal });
      const done = await this.#goes(at, tab, learned, ctx, signal, (t) => this.#p.capture(t));
      w.used = done.used;
      return { is: 'read', offers: this.#keepRows(w, at, tab, done) };
    } catch (e) {
      if (e instanceof Met) return { is: 'met', page: e.page };
      if (!(e instanceof XinuError) || !CHANGED.has(e.code) || signal.aborted) throw e;
      if (isBeside(e)) {
        w.used = [];
        const note = 'Code could not go its steps here beside another page, so search and read it yourself.';
        return { is: 'changed', note, page: await browser().visit(tab, front, { signal }) };
      }
    }
    w.used = [];
    const isOften = store().tx((t) => {
      steps.missed(t, at, true);
      w.missedAt = spentIn(t, w.runId);
      return steps.needsLook(t, this.#now(t, w));
    });
    const note = `The page is not as it was when its steps were learned, so look yourself this once: search and read it as always.${
      isOften ? ` It has changed again and again: say once that ${at.source.label} needs a look.` : ''
    }`;
    return { is: 'changed', note, page: await browser().visit(tab, front, { signal }) };
  }
  /**
   * Goes the way to the results that the owner has shown (rule 102). Nobody has proved it: a model reads what it led to,
   * and what it finds there is proved like any other way. Where it leads nowhere the model searches as always.
   */
  async #leads(
    w: Work,
    at: AtSite,
    tab: OpenTab,
    ctx: ToolContext,
    isAtFront: boolean,
  ): Promise<Taken | null> {
    const { store, steps, browser } = this.#p;
    const shown = store().readTx((r) => steps.shown(r, at));
    if (shown === null || !browser().isAloneAt(tab, at.source.origin)) return null;
    w.isTaken = true;
    const { signal } = ctx;
    const front = `${at.source.origin}/`;
    try {
      if (!isAtFront) await browser().visit(tab, front, { signal });
      const { used } = await this.#goes(at, tab, shown, ctx, signal);
      const page = await browser().look(tab, { signal });
      w.used = used;
      w.trace?.push(...traceOf(shown.steps));
      const note =
        'Code has typed the values of the plan and searched here, the way the owner has shown it. Read what stands there now, and search yourself only if that is not what was asked for.';
      return { is: 'led', page, note };
    } catch (e) {
      if (e instanceof Met) return { is: 'met', page: e.page };
      if (!(e instanceof XinuError) || !CHANGED.has(e.code) || signal.aborted) throw e;
    }
    const note = 'The way that the owner has shown leads nowhere on this page, so search it yourself.';
    return { is: 'changed', note, page: await browser().visit(tab, front, { signal }) };
  }
  /** Whether finding the new way costs more than what it may. */
  isTooDear(w: Work): boolean {
    const { missedAt } = w;
    return (
      missedAt !== undefined && this.#p.store().readTx((r) => spentIn(r, w.runId)) - missedAt > REPAIR_MICRO
    );
  }
  /** A model has found nothing there either, so the place wants no look for this run. Its steps want a new proof all the same. */
  wasEmpty(w: Work): void {
    if (w.missedAt === undefined) return;
    this.#p.store().tx((t) => {
      this.#p.steps.missed(t, this.#now(t, w), false);
    });
  }

  /**
   * A model has read the place. Code alone goes the same way once more on the live page, and only what gives the same rows
   * is learned (rule 87). Nothing of it changes what the run has found, whatever comes of it.
   */
  async prove(w: Work, tab: OpenTab, ctx: ToolContext): Promise<void> {
    const { store, steps, browser, clock, desk, failed } = this.#p;
    const way = w.trace === null ? null : stepsOf(w.trace);
    if (way === null || tab.as !== 'public') return;
    // Where the results stood. A way that begins at another origin than it ends at is none that code goes.
    const origin = URL.parse(browser().tabs.view(tab).url)?.origin ?? '';
    if (siteKey(origin) !== siteKey(w.source.origin)) return;
    const { at, may, rows } = store().readTx((r) => {
      const now = this.#now(r, w);
      const known = steps.proved(r, now);
      // The same way once more is proved once more where it has led nowhere since.
      const isGood = known?.origin === origin && isSameWay(known.steps, way) && !steps.isVoid(r, now);
      return {
        at: now,
        may: steps.mayLearn(r, now) && !isGood,
        rows: offersOf(r, now.row.runId).filter((o) => o.source === w.source.id),
      };
    });
    if (!may || !browser().isAloneAt(tab, origin)) return;
    const late = new AbortController();
    const timer = clock.setTimer(PROOF_MS, () => {
      late.abort(new XinuError('timeout', 'the steps took too long'));
    });
    const signal = AbortSignal.any([ctx.signal, late.signal]);
    try {
      const page = await browser().visit(tab, `${w.source.origin}/`, { signal });
      if (page.refusal !== undefined) throw new Met(page);
      const done = await this.#goes(at, tab, { origin, steps: way }, ctx, signal);
      const again = done.read.flatMap((found) => this.#p.offers(at, tab, found));
      if (!areSame(rows, again)) return;
      requireGoing(ctx);
      store().tx((t) => {
        steps.keep(t, this.#now(t, w), { origin, steps: way });
      });
    } catch (e) {
      if (e instanceof Met && e.page.refusal !== undefined)
        store().tx((t) => desk.note(t, w.runId, w.source, { used: w.used, isOver: true, isRefusal: true }));
      // That code cannot go this way is no failure: a model looks there the next time too.
      else if (!(e instanceof Met || isNoWay(e) || ctx.signal.aborted)) failed('tasks.steps_proof', e);
    } finally {
      timer.cancel();
    }
  }

  #now(r: Reader, w: Work): AtSite {
    return { ...this.#p.desk.at(r, w.runId, w.source.id), source: w.source };
  }
  #goes(
    { row, source }: AtSite,
    tab: OpenTab,
    way: Way,
    ctx: ToolContext,
    signal: AbortSignal,
    capture?: (tab: OpenTab) => Promise<string | undefined>,
  ): Promise<Replayed> {
    const { browser, wait, whole } = this.#p;
    return replay(way, {
      ...{ browser: browser(), tab, label: source.label, inputs: row.inputs, signal },
      going: () => {
        requireGoing(ctx);
      },
      wait: (ms) => wait(ms, signal),
      whole: () => whole(tab, signal),
      needs: [TOTAL, POINTS, CASH],
      ...(capture === undefined ? {} : { capture: () => capture(tab) }),
    });
  }
  #keepRows(w: Work, at: AtSite, tab: OpenTab, { read }: Replayed): Offer[] {
    const { store, blobs, clock, desk } = this.#p;
    const byKind = read.map((found) => this.#p.offers(at, tab, found));
    const all = byKind.flat();
    store().tx((t) => {
      putOffers(t, blobs(), all, clock.now());
      dropOffers(t, blobs(), { runId: at.row.runId, source: w.source.id, but: all });
      desk.note(t, w.runId, w.source, { used: w.used });
    });
    desk.end(w);
    return all;
  }
}
