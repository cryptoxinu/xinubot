import type { Json, Labels, RunState } from '@xinu/proto';
import { morningTold } from '../attention/morning.ts';
import { ownerZone } from '../engine/zone.ts';
import type { EngineContent, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { AUTOMATION_CHANGED_SINCE, AUTOMATION_MISSED, remember } from '../tools/schedule/notices.ts';
import type { Tool } from '../tools/types.ts';
import type { Automation, AutomationId } from './automation.ts';
import { dollars } from './cost-line.ts';
import { waitsFor } from '../engine/budget.ts';
import { NO_MODEL } from '../engine/types.ts';
import { hasActed } from './performed-acts.ts';
import { keepsPending } from './triggers/kinds.ts';
import { awayTold } from './away.ts';
import { NEWER, isOvertaken } from './beside.ts';
import { MORNING, type Sections, asCard, composeBrief, takeOver } from './brief.ts';
import { DAILY_LIMIT, countLeftOut, hadItsDay } from './daily-cap.ts';
import { SELDOM_AT, pauseAfter } from './goes-on.ts';
import { count, deliver, deliveredBy, leftWaiting, openResults } from './delivery.ts';
import { findFeeds } from './feeds.ts';
import { type StoredHolds, inForce } from './holds.ts';
import { lostModels } from './models.ts';
import {
  type Tried,
  foldedIn,
  isUnknownTooLong,
  giveBack,
  labelsOfAll,
  markKnown,
  markUnknown,
  move,
  putOff,
  retryBooking,
  retryOf,
  runAgain,
  saveState,
  splitOff,
  stateAccount,
  triggerKeys,
} from './occurrences.ts';
import type { Parts } from './parts.ts';
import { OUTDATED } from './questions.ts';
import {
  type Over,
  type StillTrue,
  awayOf,
  findJob,
  isOfBot,
  isOnTime,
  isTold,
  namesOf,
  recheck,
} from './registries.ts';
import { REFUSED, type Refusal, isOurs, mayRepeat } from './right.ts';
import {
  type Occurrence,
  type OccurrenceState,
  type Stored,
  findAutomation,
  occurrencesWhere,
  patchStored,
  readOccurrence,
} from './rows.ts';
import {
  type Ended,
  type Wanted,
  hasOnlyLooked,
  isWithoutTools,
  queueRun,
  takeBefore,
  dropWake,
  takePending,
} from './runs.ts';
import { tappedOf } from './tag.ts';
import type { Versions } from './versions.ts';
import { timeWords } from './words.ts';
import type { Found, WorkKeys } from './works.ts';

/** So long code waits for its sandbox when a model has the money to do its work in its place. */
const HANDED_AFTER_MS = 60 * 60_000;
const NO_SANDBOX = 'sandbox_unavailable';
const MOST_NAMES = 3;
const LONGEST_ANSWER = 20_000;
const BROKEN_AGAIN_MS = 5 * 60_000;
const REPAIR_EVERY_MS = 24 * 60 * 60_000;
const REPAIR = 'repair';
const NO_SECTIONS: Sections = { found: [], missing: [] };
const OVER_RUN: readonly RunState[] = [
  ...(['succeeded', 'nothing_to_do', 'cancelled', 'out_of_budget', 'failed', 'outcome_unknown'] as const),
];

/** One firing with what it belongs to. */
export interface Fired {
  s: Stored;
  a: Automation;
  /** Itself first, and then those that it stands for. */
  all: readonly Occurrence[];
}

/** What was asked of others before a run is settled. */
export interface Asked {
  /** For the morning card. */
  sections?: Sections;
  /** For one whose money was too little for its first request: what it needs. */
  offered?: Automation['budget'];
  /** Of a run without tools: its words, which are all that it could do. */
  said?: string;
}

/** What becomes of a firing, each in one transaction with everything that hangs on it (rules 16 to 18, 22, 24, 28, 30). */
export class Outcomes {
  readonly #p: Parts;
  readonly #holds: StoredHolds;
  readonly #versions: Versions;
  readonly #tools: () => readonly Tool[];

  constructor(p: Parts, o: { holds: StoredHolds; versions: Versions; tools: () => readonly Tool[] }) {
    this.#p = p;
    this.#holds = o.holds;
    this.#versions = o.versions;
    this.#tools = o.tools;
  }

  /** The deferred keys wait by themselves even when the work on the others failed. */
  #split(t: Tx, asked: Fired, tried: Tried, later: readonly string[] = []): Fired {
    const [key] = later;
    if (key === undefined) return asked;
    const all = splitOff(t, asked.all, later);
    this.notKnown(t, { ...asked, all: withKey(t, asked.s, key) }, tried);
    return { ...asked, all };
  }

  /** The code of a firing has answered. A run that is wanted is given by its id. */
  found(t: Tx, asked: Fired, found: Exclude<Found, { is: 'unknown' }>, tried: Tried): string | null {
    const given = this.#split(t, asked, tried, found.later);
    const before = goneBefore(given.all, found.worked);
    const [first, ...others] = given.all;
    if (first === undefined) return null;
    markKnown(t, given.all);
    if (found.is === 'gone') {
      move(this.#p, t, first.id, 'gated_out', { reason: CHANGED });
      return null;
    }
    const labels = unionLabels(first.labels ?? NONE, found.labels ?? NONE);
    // Its cards and its run begin with these, and so does a run that starts again after a crash.
    t.prepare('UPDATE occurrences SET labels = ? WHERE id = ?').run([JSON.stringify(labels), first.id]);
    const o = { ...first, labels };
    const f = { ...given, all: [o, ...others] };
    const kept = { ...(found.state === undefined ? {} : { state: found.state }), before };
    if (found.is === 'gate') {
      if (f.a.brief === true && (!found.wake || !this.#mayAskNow(t, f))) {
        this.#morning(t, f, [], found.sections ?? NO_SECTIONS);
        this.#well(t, f, 'gated_out', 1, found.state);
        return null;
      }
      if (!found.wake) {
        this.#well(t, f, 'gated_out', 0, found.state);
        return null;
      }
      const context = found.context === undefined ? {} : { context: found.context };
      const forRun = found.forRun === undefined ? {} : { forRun: found.forRun };
      return this.#ask(t, f, { task: f.a.prompt ?? '', ...context, ...forRun, ...kept });
    }
    if (found.mayTell?.(t) === false) {
      move(this.#p, t, o.id, 'gated_out', { reason: CHANGED });
      return null;
    }
    const job = findJob(f.a.job?.runner ?? '');
    const { wake } = found;
    // Without a word of its own at the end a job has kept nothing yet, and with one that is done already nothing is again.
    if (wake !== undefined && (job?.before === undefined || found.isDone === true))
      return this.#ask(t, f, {
        ...{ task: wake.task ?? JUDGE, context: wake.context, ...kept },
        ...(found.isDone === true ? { wake } : {}),
      });
    const isUnsafe = found.toldIfStopped === true;
    const may = isUnsafe ? 'fire' : (job?.before?.(t, o, f.a.job?.params ?? {}) ?? 'fire');
    if (may !== 'fire') {
      if (may === 'skip') move(this.#p, t, o.id, 'skipped', { reason: 'not_now' });
      else putOff(t, o.id, may.moveTo);
      return null;
    }
    if (wake !== undefined) {
      // All that the job did is kept now, so what it saved belongs to that and does not wait for the run.
      if (found.state !== undefined && !isOvertaken(t, o)) saveState(this.#p, t, f.s, found.state);
      const run = this.#ask(t, f, { ...{ task: wake.task ?? JUDGE, context: wake.context, before }, wake });
      job?.ended?.(t, o, f.a.job?.params ?? {}, null);
      return run;
    }
    const cards = found.result === 'nothing' ? [] : cardsOf(found);
    // What is not safe now is so whether or not what started it still holds.
    const isChecked = !isUnsafe && (cards.length > 0 || found.cardAtDelivery !== undefined);
    if (found.result === 'report' && isChecked) {
      const hasRun = found.over === undefined;
      // What the work was not given cannot stand in its words. A rebuilt card is asked for with all of them.
      const notGiven = cards.length > 0 ? before : [];
      const still = atDelivery(t, f, notGiven);
      if (still.unknown === true && hasRun) {
        // What is free finds the same again. Any other would do twice what it has done.
        if (found.state !== undefined && !mayRepeat(f.a)) saveState(this.#p, t, f.s, found.state);
        this.#keptBack(t, f);
        return null;
      }
      // A static report cannot drop just the part about a lost input. A rebuilt card can.
      const lost = cards.length > 0 ? lostIn(still, f.all, notGiven) : [];
      if (lost.length > 0) {
        // The others are told of all the same, by a new look that knows nothing of the one that has gone.
        f.all = this.#without(t, f.all, lost);
        // One that did nothing says only that, and it is true of the others.
        if (hasRun) {
          if (mayRepeat(f.a)) giveBack(t, f.all[0]?.id ?? o.id);
          else this.#doneUntold(t, f, found.state);
          return null;
        }
      }
      if (still.isGone && cards.length > 0 && hasRun && !mayRepeat(f.a)) {
        this.#doneUntold(t, f, found.state, 'all');
        return null;
      }
      const made = still.isGone ? null : found.cardAtDelivery?.(t, still.keys, this.#p.clock.now());
      if (made === null) {
        move(this.#p, t, o.id, 'gated_out', { reason: CHANGED });
        return null;
      }
      if (made !== undefined) {
        // A folded card can omit even the first booking. Keep its delivery on a key it actually showed.
        const missing = f.all.filter((x) => !made.keys.includes(x.key)).map((x) => x.key);
        if (missing.length > 0) f.all = this.#without(t, f.all, missing);
        cards.push(made.card);
        const head = f.all[0] ?? o;
        head.labels = unionLabels(unionLabels(head.labels ?? NONE, found.labels ?? NONE), made.labels);
        t.prepare('UPDATE occurrences SET labels = ? WHERE id = ?').run([
          JSON.stringify(head.labels),
          head.id,
        ]);
      }
    }
    const ids = deliver(this.#p, t, f, cards);
    if (found.over !== undefined) {
      this.#over(t, f, found.over);
      return null;
    }
    this.#well(t, f, ids.length === 0 ? 'nothing_to_do' : 'done', ids.length, found.state);
    job?.ended?.(t, f.all[0] ?? o, f.a.job?.params ?? {}, ids[0] ?? null);
    return null;
  }

  /** It ends here, and its cards have said what there is to say. */
  #over(t: Tx, f: Fired, why: Over): void {
    if (why === 'failed' || why === 'not_known')
      return this.#badly(t, f, why, { mayAgain: false, isTold: true });
    const [o] = f.all;
    if (o !== undefined) move(this.#p, t, o.id, why === 'changed' ? 'gated_out' : 'skipped', { reason: why });
    if (why === 'missed') this.#endOnce(t, f);
  }

  /**
   * One of its connections stopped while it was at work, and it has found something. Work that is free looks again once the
   * connection is back. Any other does not run twice: its report goes out, or the owner hears that there was something.
   */
  heldMeanwhile(
    t: Tx,
    asked: Fired,
    found: Extract<Found, { is: 'gate' | 'job' }>,
    tried: Tried,
  ): string | null {
    const [o] = asked.all;
    if (mayRepeat(asked.a)) {
      if (o !== undefined) giveBack(t, o.id);
      return null;
    }
    if (found.is === 'job' && found.wake === undefined) return this.found(t, asked, found, tried);
    // It has kept nothing of its work yet, so it does it once the connection is back.
    if (o !== undefined && found.is === 'job' && findJob(asked.a.job?.runner ?? '')?.before !== undefined) {
      giveBack(t, o.id);
      return null;
    }
    this.#doneUntold(t, this.#split(t, asked, tried, found.later), found.state, 'held');
    return null;
  }

  /** These have gone and are over. The others stay one firing, in the row that is at work. */
  #without(t: Tx, all: readonly Occurrence[], gone: readonly string[]): Occurrence[] {
    const stay = splitOff(t, all, gone);
    const head = all.find((x) => !stay.some((y) => y.id === x.id));
    if (head !== undefined) move(this.#p, t, head.id, 'gated_out', { reason: CHANGED });
    return stay;
  }
  /** Its code has run and does not run twice, and its words may speak of something that has gone since. */
  #doneUntold(t: Tx, f: Fired, state: Json | undefined, why: keyof typeof UNTOLD = 'part'): void {
    const names = why === 'all' ? '' : namesIn(t, f, ' Look for yourself: ');
    this.tell(
      t,
      f.s,
      'automation_failed',
      `“${f.a.name}” has run, but ${UNTOLD[why]}. So its result was not sent.${names}`,
      labelsOfAll(f.all, NONE),
    );
    this.#well(t, f, 'done', 0, state);
  }

  /**
   * Nobody can say whether these still hold. They are asked about again, each for a day since the first time that nobody
   * could say it. One whose source is away was not asked about, so its day has not begun. False: that is over for all of
   * them, and the owner has been told.
   */
  notKnown(t: Tx, f: Fired, tried: Tried): boolean {
    const { all } = f;
    const kept = all.filter(
      (o) => keepsPending(t, f.s, f.a, o.key) || awayOf(t, f.s, f.a, triggerKeys(t, f.a, [o])) === 'all',
    );
    markKnown(t, kept);
    const asked = all.filter((o) => !kept.includes(o));
    const over = markUnknown(t, asked, tried).filter((o) => isUnknownTooLong(o, tried.now));
    if (over.length < all.length) {
      if (over.length === 0) return true;
      const keys = over.map((o) => o.key);
      splitOff(t, all, keys);
      this.#unconfirmed(t, { ...f, all: withKey(t, f.s, keys[0] ?? '') });
      return true;
    }
    this.#unconfirmed(t, { ...f, all: over });
    return false;
  }
  /**
   * There is no sandbox for its code. That is tried again and again, so this waits for it, and what fires meanwhile is
   * one with it. False: that is over, and the owner has been told or a model does the work this once.
   */
  noSandbox(t: Tx, f: Fired, tried: Tried): boolean {
    const { now } = tried;
    // It has nothing to do with the network.
    const all = markUnknown(t, f.all, { ...tried, isOffline: false });
    if (hasModel(f.a) && !wasHanded(t, f.s, now)) {
      if (all.every((o) => now - (o.unknownSince ?? now) < HANDED_AFTER_MS)) return true;
      this.failed(t, f, NO_SANDBOX, tried);
      return false;
    }
    if (!all.some((o) => isUnknownTooLong(o, now))) return true;
    this.withoutSandbox(t, f);
    return false;
  }
  /** It waited for its sandbox until it was too late. Nobody would miss a report that they do not know of. */
  withoutSandbox(t: Tx, f: Fired): void {
    this.tell(
      ...([t, f.s, 'automation_failed'] as const),
      `“${f.a.name}” did not run: the sandbox of this Mac, in which its code runs, was off for too long. It is tried again at its next time.`,
    );
    this.#badly(t, f, NO_SANDBOX, { isTold: true });
  }
  #unconfirmed(t: Tx, f: Fired): void {
    const [o] = f.all;
    const hasBegun = o !== undefined && findJob(f.a.job?.runner ?? '')?.hasBegun?.(t, o) === true;
    this.tell(
      ...([t, f.s, 'automation_failed'] as const),
      `“${f.a.name}” did not ${hasBegun ? 'go on' : 'start'}: for a day nobody could check whether what started it still holds.${namesIn(t, f, ' Look for yourself: ')}`,
      labelsOfAll(f.all, NONE),
    );
    this.#badly(t, f, 'not_known', { isTold: true });
  }

  /**
   * One whose own model is gone goes on with those that were chosen for its bot (`aloneChain`), and says so once. The runs of
   * a day are counted here, in the transaction that begins one, so that what was gone by now has taken none of them.
   */
  #ask(t: Tx, f: Fired, w: Wanted): string | null {
    const [o] = f.all;
    if (lostModels(this.#p, f.a).length > 0) this.#tellLost(t, f);
    const now = this.#p.clock.now();
    if (o !== undefined && hadItsDay(t, f.s, f.a, now)) {
      move(this.#p, t, o.id, 'skipped', { reason: DAILY_LIMIT });
      countLeftOut(t, this.#holds, f, now);
      return null;
    }
    return queueRun(this.#p, t, f, w);
  }

  #tellLost(t: Tx, { s, a }: Fired): void {
    const told = `model:${s.approvedDigest ?? ''}`;
    if (s.toldDigest === told) return;
    patchStored(t, s, { toldDigest: told });
    const what = `The model that was chosen for “${a.name}” is gone. It goes on with the one that its bot uses. Choose another if you want.`;
    this.tell(t, s, 'automation_changed', what);
  }

  #well(t: Tx, f: Fired, to: OccurrenceState, results: number, state: Json | undefined): void {
    const [o] = f.all;
    if (o === undefined) return;
    move(this.#p, t, o.id, to);
    if (state !== undefined && !isOvertaken(t, o)) saveState(this.#p, t, f.s, state);
    patchStored(t, f.s, { failures: 0, budgetHits: 0 });
    if (results > 0) handOn(t, f, o);
    const enough = results > 0 ? count(t, this.#holds, f.s, f.a, results) : null;
    if (enough !== null) this.#versions.disable(t, f.s, enough);
    else this.#endOnce(t, f);
  }
  /** Nothing starts it again. */
  #endOnce(t: Tx, { s, a }: Fired): void {
    if (a.trigger.kind !== 'once' || findJob(a.job?.runner ?? '')?.endsItself === true) return;
    // A later step of it is still to come.
    const hasMore = "bot = ? AND automation = ? AND state = 'due'";
    if (occurrencesWhere(t, hasMore, [s.bot, s.slug]).length > 0) return;
    if (findAutomation(t, s)?.nextDueAt === null) this.#versions.disable(t, s, 'over');
  }

  /** Its code failed. One that has money for it hands this firing to a model, once a day (rule 56). */
  failed(t: Tx, asked: Fired, reason: string, tried: Tried, { later, worked }: WorkKeys = {}): string | null {
    const f = this.#split(t, asked, tried, later);
    const [o] = f.all;
    if (o === undefined) return null;
    const { a, s } = f;
    // Existing tracker files keep their writers when a new recipe ships. Only the owner can extend that list.
    if (
      s.failures === 0 &&
      reason === 'not_a_writer' &&
      a.gate !== undefined &&
      'builtin' in a.gate &&
      a.gate.builtin === 'pipeline.participant'
    ) {
      this.tell(
        t,
        s,
        'automation_failed',
        `To let ${s.bot} update the pipeline, add it to writers in spaces/${s.space}/trackers/pipeline.yaml and confirm the edit.`,
      );
      this.#badly(t, f, reason, { isTold: true });
      return null;
    }
    if (!hasModel(a)) {
      this.#badly(t, f, reason);
      return null;
    }
    const now = this.#p.clock.now();
    if (wasHanded(t, s, now)) {
      if (s.failures === 0)
        this.tell(
          ...([t, s, 'automation_failed'] as const),
          `The check of “${a.name}” failed again after a repair. It is tried again at its next time.`,
        );
      this.#badly(t, f, reason, { isTold: true });
      return null;
    }
    t.prepare(
      'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
    ).run([stateAccount(s), REPAIR, String(now), now]);
    const code =
      a.script === undefined ? `The task “${a.task?.name ?? ''}”` : `This script:\n${a.script.source}\n\n`;
    return queueRun(this.#p, t, f, {
      task: `${code} failed (${reason}). Do its work this once, with the tools you have. Then say on the card what failed.`,
      before: goneBefore(f.all, worked),
    });
  }

  /**
   * `mayAgain`: whether once more is safe to offer. What may have been done already is not. `isTold`: the owner has a card
   * about this very firing.
   */
  #badly(
    t: Tx,
    { s, a, all }: Fired,
    reason: string,
    { mayAgain = true, isTold = false }: { mayAgain?: boolean; isTold?: boolean } = {},
  ): void {
    const [o] = all;
    if (o === undefined) return;
    move(this.#p, t, o.id, 'failed', { reason });
    if (isOnTime(a)) return;
    if (a.trigger.kind === 'once' && findAutomation(t, s)?.nextDueAt === null) {
      if (mayAgain) return this.#offerNow(t, s, `“${a.name}” failed, and it was to run once.`);
      this.#versions.disable(t, s, 'over');
      return this.tell(
        t,
        s,
        'automation_failed',
        `“${a.name}” ended, and nobody knows whether all of it was done.`,
      );
    }
    this.#countFailure(t, s, a.name, isTold);
    findJob(a.job?.runner ?? '')?.failed?.(t, a.job?.params ?? {});
  }
  /**
   * The code has run, and nobody can say whether what fired it still holds. It is not told, for it may be wrong; it is not
   * done again, for that costs again; and the owner hears that there was something.
   */
  #keptBack(t: Tx, f: Fired): void {
    this.tell(
      t,
      f.s,
      'automation_failed',
      `“${f.a.name}” has run, but nobody could check whether what started it still holds. So its result was not sent.${namesIn(t, f, ' Look for yourself: ')}`,
      labelsOfAll(f.all, NONE),
    );
    this.#badly(t, f, 'not_known', { mayAgain: false, isTold: true });
  }
  /** Told at the first time, and not again until it has worked: the owner misses what did not come (R-707). */
  #countFailure(t: Tx, s: Stored, name: string, isTold = false): void {
    const failures = s.failures + 1;
    patchStored(t, s, { failures });
    if (failures === 1 && !isTold)
      this.tell(t, s, 'automation_failed', `“${name}” failed. It is tried again at its next time.`);
    if (failures === SELDOM_AT)
      this.tell(
        ...([t, s, 'automation_failed'] as const),
        `“${name}” failed ten times in a row. It is tried less often from now on, and at least once a day, until it works.`,
      );
  }

  /** Something in it cannot be read or judged. This firing is over with it, so that no other waits behind it. */
  broken(t: Tx, occurrence: string, reason: string): void {
    const o = readOccurrence(t, occurrence);
    if (o.state !== 'due' && o.state !== 'running') return;
    move(this.#p, t, o.id, 'failed', { reason });
    const s = findAutomation(t, o);
    if (s !== null) this.#countFailure(t, s, inForce(this.#p, t, s)?.name ?? s.slug);
  }
  /** The same before there was a firing: this one is looked at again a little later, and keeps its key. */
  unplanned(t: Tx, id: AutomationId): void {
    const s = findAutomation(t, id);
    if (s === null || s.nextDueAt === null) return;
    const pause = Math.max(BROKEN_AGAIN_MS, pauseAfter(s.failures));
    patchStored(t, s, { nextDueAt: this.#p.clock.now() + pause });
    this.#countFailure(t, s, s.slug);
  }

  /** The day that its task is for is behind us (rule 41 of L89). It ends with it, and says so. */
  dayOver(t: Tx, s: Stored, a: Automation): void {
    this.tell(t, s, 'automation_over', `“${a.name}” has ended: the day that it was for is over.`);
  }

  /** Work for one time came too late for it (rule 13). It is over, and the owner may still have it (rule 58). */
  tooLate(t: Tx, s: Stored, a: Automation, dueAt: number): void {
    this.#offerNow(t, s, `“${a.name}” was due on ${timeWords(dueAt, ownerZone(t))} and did not run.`);
  }
  #offerNow(t: Tx, s: Stored, what: string): void {
    this.#versions.disable(t, s, 'over');
    const card = this.#holds.tell(t, s, AUTOMATION_MISSED, `${what} Run it now?`, ['run_now', 'ack']);
    remember(t, this.#p.clock, s, card, s.approvedDigest ?? '');
  }

  /** The morning card comes every day: without money or a model of its own it is what code puts together. */
  #mayAskNow(t: Tx, { s, a }: Fired): boolean {
    return waitsFor(t, { ...s, priority: a.priority }, this.#p.clock.now()) === null;
  }
  /** One card with one push, whatever became of its run, and nothing of what it holds stands alone any more (rule 44). */
  #morning(t: Tx, f: Fired, own: readonly string[], sections: Sections): void {
    const made = composeBrief(this.#p, t, f, own, sections);
    deliver(this.#p, t, f, [asCard(made)], { labels: made.labels, key: `${f.all[0]?.id ?? ''}${MORNING}` });
    takeOver(t, made.takes);
    awayTold(t);
    morningTold(t);
  }

  /** The run of a firing is over. */
  settled(t: Tx, e: Ended, { sections = NO_SECTIONS, offered, said = '' }: Asked = {}): void {
    const o = readOccurrence(t, e.id);
    if (o.state !== 'running') return;
    const s = findAutomation(t, o);
    const a = s === null ? null : inForce(this.#p, t, s);
    const isOver = e.state !== null && e.state !== 'cancelled';
    // Without its source nobody can say whether it still holds, so what came of it waits for that.
    if (isOver && s !== null && a !== null && isAwayNow(t, { s, a, all: foldedIn(t, o) })) return;
    const pending = takePending(t, o, o.id);
    const before = takeBefore(t, o, o.id);
    // One that was held back before it began is asked for again, without the work before it.
    if (!(e.state === 'cancelled' && e.reason === 'held')) dropWake(t, o, o.id);
    if (e.state === null || s === null || a === null) {
      if (e.state !== null) deliveredBy(this.#p, t, o, e.runId);
      return move(this.#p, t, o.id, e.state === 'succeeded' ? 'done' : 'skipped', { reason: 'gone' });
    }
    const f = { s, a, all: foldedIn(t, o) };
    const isPlain = isOver && a.brief !== true && isWithoutTools(t, e.runId);
    const isAnswered = e.state === 'succeeded' || (e.state === 'nothing_to_do' && said !== '');
    const still = isAnswered || isPlain ? atDelivery(t, f, before) : null;
    if (still !== null && (still.isGone || (isAnswered && still.unknown === true))) {
      // What it wrote speaks of something that has changed since, or of which nobody knows that.
      for (const id of openResults(t, e.runId)) t.updateCard(id, { state: 'superseded' });
      // What it did outside stays done, whatever has changed since.
      if (still.isGone)
        return move(this.#p, t, o.id, hasActed(t, e.runId) ? 'done' : 'gated_out', { reason: CHANGED });
      // The run is paid for. Without this the check before it would ask for the same one again.
      if (pending !== undefined && !isOvertaken(t, o) && isTold(t, a, e.runId, pending))
        saveState(this.#p, t, s, pending);
      return this.#keptBack(t, f);
    }
    const lost = still === null ? [] : lostIn(still, f.all, before);
    if (lost.length > 0) {
      f.all = this.#without(t, f.all, lost);
      const shown = openResults(t, e.runId);
      if (isAnswered && (said !== '' || shown.length > 0)) {
        // Its words may speak of the one that has gone. One that has only looked looks again without it.
        const mayAgain = isPlain || hasOnlyLooked(t, this.#tools(), e.runId);
        for (const id of shown) t.updateCard(id, { state: 'superseded' });
        if (mayAgain) return runAgain(t, o.id);
        const state = pending !== undefined && isTold(t, a, e.runId, pending) ? pending : undefined;
        return this.#doneUntold(t, f, state);
      }
    }
    const cards = isPlain
      ? deliver(this.#p, t, f, [isAnswered && said !== '' ? asText(said) : unansweredCard(t, f, e.state)])
      : deliveredBy(this.#p, t, o, e.runId);
    const wasHeldBack = e.state === 'cancelled' && e.reason === 'held';
    if (a.brief === true && OVER_RUN.includes(e.state) && !wasHeldBack) this.#morning(t, f, cards, sections);
    const results = a.brief === true ? 1 : cards.length;
    // The owner has a card about this firing, also when code alone wrote it.
    const isShown = isPlain || a.brief === true;
    switch (e.state) {
      case 'succeeded':
      case 'nothing_to_do':
        if (isPlain && said === '') return this.#badly(t, f, 'no_answer', { isTold: true });
        // What the check has found is still to be told, so nothing of it is saved and the next check finds it again.
        if (pending !== undefined && !isTold(t, a, e.runId, pending)) return this.#badly(t, f, 'not_told');
        // An act outside is nothing that the owner could open, so it counts for the state and not as a result unread.
        if (results > 0 || hasActed(t, e.runId) || leftWaiting(t, e.runId))
          return this.#well(t, f, 'done', results, pending);
        return this.#well(t, f, 'nothing_to_do', 0, pending);
      case 'cancelled':
        if (e.reason !== 'held')
          return move(this.#p, t, o.id, 'skipped', {
            reason: [NEWER, OUTDATED].includes(e.reason) ? e.reason : 'stopped',
          });
        // It was held back before it began: what holds it decides when, or whether, it starts again.
        return runAgain(t, o.id);
      case 'out_of_budget':
        return this.#outOfBudget(t, f, e.reason, offered);
      case 'failed':
        if (e.reason === NO_MODEL) {
          const text = `“${a.name}” could not be done: no model has answered for a day. It is tried again at its next time.`;
          if (s.failures === 0 && a.trigger.kind !== 'once' && a.brief !== true)
            this.tell(t, s, 'automation_failed', text);
        }
        return this.#badly(t, f, e.reason === '' ? e.state : e.reason, {
          isTold: isShown || e.reason === NO_MODEL,
        });
      case 'outcome_unknown':
        return this.#badly(t, f, e.reason === '' ? e.state : e.reason, { mayAgain: false, isTold: isShown });
      case 'queued':
      case 'running':
      case 'needs_owner':
        // It is not over.
        return;
    }
  }

  #outOfBudget(t: Tx, { s, a, all }: Fired, why: string, offered?: Automation['budget']): void {
    const [o] = all;
    if (o === undefined) return;
    const [limit, sent] = why.split('.', 2);
    if (retryBooking(this.#p, t, s, a, o, sent === 'no_request')) return;
    move(this.#p, t, o.id, 'failed', { reason: 'out_of_budget' });
    // Any other limit is not of its making, and whoever keeps it tells of it.
    if (limit !== 'run' && limit !== 'automation') return;
    const [name, unit] =
      limit === 'run' ? (['perRunMicro', 'a run'] as const) : (['perDayMicro', 'a day'] as const);
    const own = a.budget[name];
    if (sent === 'no_request') {
      this.tell(
        ...([t, s, 'automation_budget'] as const),
        `“${a.name}” cannot begin: ${dollars(own)} ${unit} is less than its first request can cost. Give it ${dollars(Math.max(offered?.[name] ?? 0, 2 * own))} ${unit}.`,
      );
      return;
    }
    patchStored(t, s, { budgetHits: s.budgetHits + 1 });
    // Once for all that follow each other. The next one that ends well begins a new row.
    if (s.budgetHits > 0) return;
    this.tell(
      ...([t, s, 'automation_budget'] as const),
      `“${a.name}” stopped at its budget of ${dollars(own)} ${unit}, before it was done. It runs again at its next time with the same budget. Give it more if that is too little.`,
    );
  }

  /** It may not start as it is. One notice for each thing that has changed (rule 4). */
  refused(t: Tx, s: Stored, why: Refusal, digest: string = why): void {
    if (why === 'expired') return this.#versions.disable(t, s, why);
    if (['held', 'archived', 'disabled', 'unsigned'].includes(why) || s.toldDigest === digest) return;
    patchStored(t, s, { toldDigest: digest });
    const a = inForce(this.#p, t, s);
    // Whatever it serves says so itself.
    if (isOurs(a)) return;
    const name = a?.name ?? s.slug;
    this.tell(t, s, 'automation_changed', `“${name}” was not started. ${REFUSED[why]}`);
  }

  /** What was started by hand was another version than the one in force. The owner may still have this one. */
  changedSince(t: Tx, s: Stored, keys: readonly string[]): void {
    const name = inForce(this.#p, t, s)?.name ?? s.slug;
    const who = keys.every(isOfBot) ? 'its bot asked for it' : 'you tapped Run now';
    const text = `“${name}” has changed since ${who}, so it did not start. Run it as it is now?`;
    const card = this.#holds.tell(t, s, AUTOMATION_CHANGED_SINCE, text, ['run_now', 'ack']);
    remember(t, this.#p.clock, s, card, tappedOf(s));
  }

  tell(t: Tx, s: Stored, code: string, text: string, labels?: Labels): void {
    this.#holds.tell(t, s, code, text, undefined, labels);
  }
}

/** What went out goes into the system that this one names, too. */
function handOn(t: Tx, { s, a }: Fired, o: Occurrence): void {
  const { feed } = a.delivery;
  if (feed === undefined) return;
  const cards = t
    .prepare('SELECT card_id FROM deliveries WHERE occurrence_id = ? ORDER BY rowid')
    .all([o.id])
    .map((x) => String(x['card_id']));
  findFeeds()?.fed(t, { bot: s.bot, slug: s.slug, space: s.space }, feed, { key: o.id, cards });
}

/** When its code cannot do the work, a model may do it in its place. */
const hasModel = (a: Automation): boolean =>
  (a.script !== undefined || a.task !== undefined) && a.budget.perRunMicro > 0;
/** That happens once a day. */
function wasHanded(t: Tx, s: Stored, now: number): boolean {
  const last = t
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([stateAccount(s), REPAIR])?.['position'];
  return last !== undefined && now - Number(last) < REPAIR_EVERY_MS;
}
/** Why the owner does not get what some work has found. */
const UNTOLD = {
  part: 'part of what started it is gone since',
  all: 'what started it is gone since',
  held: 'one of its connections was stopped meanwhile',
} as const;
/** What fired it does not hold any more. */
const CHANGED = 'changed';
/** A run has worked with all of them, so one without its source is enough. */
const isAwayNow = (t: Tx, { s, a, all }: Fired): boolean =>
  awayOf(t, s, a, triggerKeys(t, a, all)) !== 'none';
/** All that is one firing with the one of this key, itself first. */
function withKey(t: Tx, { bot, slug }: AutomationId, key: string): Occurrence[] {
  const [own] = occurrencesWhere(t, 'bot = ? AND automation = ? AND trigger_key = ?', [bot, slug, key]);
  return own === undefined
    ? []
    : foldedIn(t, own.foldedInto === undefined ? own : readOccurrence(t, own.foldedInto));
}
/** What fired it, after these words. Nothing, when its source has no names for that. */
function namesIn(t: Tx, { s, a, all }: Fired, before: string): string {
  const names = namesOf(t, s, a, triggerKeys(t, a, all));
  if (names.length === 0) return '';
  const more = names.length - MOST_NAMES;
  return `${before}${names.slice(0, MOST_NAMES).join(' , ')}${more > 0 ? ` and ${more} more` : ''}`;
}
const asText = (text: string): EngineContent => ({
  kind: 'text',
  body: { markdown: text.length <= LONGEST_ANSWER ? text : `${text.slice(0, LONGEST_ANSWER)}…` },
});
const WHY_NOT: Partial<Record<RunState, string>> = {
  out_of_budget: 'its money was used up before the model had answered',
  succeeded: 'the model gave no answer',
  nothing_to_do: 'the model gave no answer',
};
/** Something happened and no model has said a word about it. The owner hears at least what it was. */
const unansweredCard = (t: Tx, f: Fired, state: RunState | null): EngineContent =>
  asText(
    `“${f.a.name}” has nothing to say about what started it: ${(state === null ? undefined : WHY_NOT[state]) ?? 'the model could not finish'}.${namesIn(t, f, '\n\nLook for yourself: ')}`,
  );
/** Those that had gone before the work began, so that it knows nothing of them. */
const goneBefore = (all: readonly Occurrence[], worked: readonly string[] | undefined): string[] =>
  worked === undefined ? [] : all.map((x) => x.key).filter((k) => !worked.includes(k));
const atDelivery = (t: Tx, { s, a, all }: Fired, before: readonly string[]) => {
  const keys = triggerKeys(t, a, all).filter((k) => !before.includes(k));
  return recheck(t, s, a, keys, 'delivery');
};
/**
 * All that have gone, once one of those that the work was given has, and others hold. A retry of a booking has its own key,
 * apart from the firings that are checked.
 */
function lostIn(
  still: StillTrue & { isGone: boolean },
  all: readonly Occurrence[],
  before: readonly string[],
): string[] {
  if (still.isGone || still.unknown === true || retryOf(all[0]) !== undefined) return [];
  const gone = all.map((x) => x.key).filter((k) => !still.keys.includes(k) && !still.eventKeys?.includes(k));
  return gone.every((k) => before.includes(k)) ? [] : gone;
}
const JUDGE = 'Code has done its part and needs a judgement. Look at what it found, and do what it asks for.';
const cardsOf = (found: Extract<Found, { is: 'job' }>) => [
  ...(found.card === undefined ? [] : [found.card]),
  ...(found.cards ?? []),
  ...(found.text === undefined || found.card !== undefined || found.cards !== undefined
    ? []
    : [{ kind: 'text' as const, body: { markdown: found.text } }]),
];
