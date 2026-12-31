import type { AutomationRunAnswer } from '@xinu/proto';
import { fault } from '../engine/fault.ts';
import { waitsFor } from '../engine/budget.ts';
import { isClosedSpace } from '../engine/registry.ts';
import { type Reader, findRun, isPaused } from '../engine/rows.ts';
import type { HostProbe, LimitName } from '../engine/types.ts';
import { Wakes } from '../engine/wakes.ts';
import { noteWrongClock } from '../engine/wrong-clock.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { Contexts } from '../runtime/context.ts';
import { type EventRow, type OwnerStateRow, type Tx, openOf } from '../store/index.ts';
import { type Automation, type AutomationId, isTimed, nameOf } from './automation.ts';
import { WAIT_MS, askSections, isGathering } from './brief.ts';
import { NEWER, isAtWork, isBusy, overtakenAsks } from './beside.ts';
import { DAILY_LIMIT, countLeftOut, dayWords, hadItsDay } from './daily-cap.ts';
import { opened, openedIn } from './delivery.ts';
import { type Form, formOf, isTaskOver } from './forms.ts';
import { restsUntil, tellLate } from './goes-on.ts';
import { type StoredHolds, inForce, isOfAccount } from './holds.ts';
import { moved, tooLate } from './missed.ts';
import {
  type Tried,
  advance,
  begin,
  foldedIn,
  giveBack,
  handOn,
  markKnown,
  move,
  setNext,
  splitOff,
  staleIn,
  takeBack,
  triggerKeys,
} from './occurrences.ts';
import { type FirstCost, offeredBudget } from './offer.ts';
import { trialsOver } from './convert-offer.ts';
import type { Asked, Fired, Outcomes } from './outcomes.ts';
import { OUTDATED, outdatedAsks, tellOutdated, tellQuestions } from './questions.ts';
import {
  type Over,
  awayOf,
  findJob,
  isByHand,
  isImmediate,
  isKept,
  isOnTime,
  timesOf,
} from './registries.ts';
import { isExtra } from './reminder-form.ts';
import { type Refusal, isBotThere, judge } from './right.ts';
import {
  type Occurrence,
  type Stored,
  automationsWhere,
  findAutomation,
  occurrenceOf,
  occurrencesWhere,
  patchStored,
  readOccurrence,
} from './rows.ts';
import type { RunLog } from './run-log.ts';
import { type Ended, endedRuns, isWithoutTools, keepAsked } from './runs.ts';
import type { Versions } from './versions.ts';
import { LIMITS } from './view.ts';
import { type WorkParts, type WorkResult, doWork } from './works.ts';

const MINUTE = 60_000;
/** The clock of the host may jump, and a sleep stops every timer, so it is looked at this often while anything waits. */
const LOOK_AGAIN_MS = MINUTE;
const RETRY_MS = 5000;
/** While nobody can say whether a firing still holds, it is asked again at least this often. */
const LONGEST_UNKNOWN_MS = 60 * MINUTE;
/** After a start the daemon settles before what was missed is made up for, one thing at a time (rule 59). */
const CATCH_UP_MS = 2 * MINUTE;
/** So long at most code waits for a quieter host. */
const BUSY_MS = 10 * MINUTE;
const MAX_LOAD = 1.5;
/** The sign of macOS for enough memory. */
const NORMAL = 1;
const SCRIPTS_AT_ONCE = 2;
/** What fires at once and was not taken in this time is over: a light is not switched on an hour later. */
const IMMEDIATE_MS = MINUTE;
/** A pass that comes so much later than its timer was set for: the Mac slept, or its clock was put forward. */
const SLEPT_MS = 5 * MINUTE;
/** What an event of another part of the daemon may change here. Any other leaves the scheduler asleep. */
const WAKES_IT = new Set([
  ...['run.state', 'automation.changed', 'bot.changed', 'mandate.changed', 'device.changed'],
  ...['system.paused', 'system.resumed', 'budget.reached'],
]);

export interface SchedulerParts extends WorkParts {
  probe: () => HostProbe;
  notify: (threadId: string) => void;
  cancel: (runId: string, by: string) => void;
  firstCost: () => FirstCost | null;
  runLog: Pick<RunLog, 'open' | 'more' | 'close'>;
  /** This Mac has no network now. */
  isOffline: () => boolean;
}
interface AtWork {
  abort: AbortController;
  isScript: boolean;
  ended: PromiseWithResolvers<void>;
}
/** A firing of which nobody could say whether it still holds, or whose code has no sandbox. Since when stands in its row. */
interface Unknown {
  until: number;
  /** What the owner is told who starts it by hand meanwhile. */
  why: string;
  times: number;
  /** Retiring a firing can leave the same head row, even with a different key. */
  keys: readonly string[];
}
/**
 * `why`: a whole sentence, for an owner who has just started it by hand. `isAway`: its source is not here. That keeps no
 * other firing of the same automation waiting.
 */
type Stays = { go: false; again?: number; why?: string; isAway?: true };
type Verdict = { go: true; f: Fired } | Stays;

/**
 * Starts work by itself. One pass reads the rows and does whatever is due; nothing is remembered between two, so a lost
 * call or a crash loses nothing. It sleeps until the nearest time, and does not wake while nothing is due.
 */
export class Scheduler {
  readonly #p: SchedulerParts;
  readonly #holds: StoredHolds;
  readonly #versions: Versions;
  readonly #outcomes: Outcomes;
  readonly #wakes: Wakes;
  readonly #work = new Map<string, AtWork>();
  /** A process that comes after this one asks at once. */
  readonly #unknown = new Map<string, Unknown>();
  /** When this process began. What was due before that is made up for. */
  #since = 0;
  /** When the next pass was to come. */
  #wakeAt: number | null = null;
  #open = false;
  #passing = false;
  #again = false;
  #unhook: (() => void)[] = [];

  constructor(p: SchedulerParts, o: { holds: StoredHolds; versions: Versions; outcomes: Outcomes }) {
    this.#p = p;
    this.#holds = o.holds;
    this.#versions = o.versions;
    this.#outcomes = o.outcomes;
    this.#wakes = new Wakes(p.clock, { error: (...a) => p.log().error(...a) });
  }

  begin(): void {
    const store = this.#p.store();
    this.#since = this.#p.clock.now();
    // Nothing of this process works yet, so what looks as if it did was left by one that is gone.
    store.tx(takeBack);
    this.#unhook = [
      store.onCommit((events) => this.#saw(events)),
      store.onState((states) => this.#opened([], states)),
    ];
    this.#p.runLog.open();
    this.#open = true;
    this.pulse();
  }
  async close(): Promise<void> {
    this.#open = false;
    for (const undo of this.#unhook.splice(0)) undo();
    this.#wakes.close();
    this.#stopWork();
    await Promise.all([...this.#work.values()].map((w) => w.ended.promise));
    await this.#p.runLog.close();
  }
  /** Of these nothing waits or works any more: a script ends with this commit, and what it finds is not looked at. */
  drop(t: Tx, those: readonly AutomationId[], reason: string): void {
    const open = those.flatMap(({ bot, slug }) =>
      occurrencesWhere(t, "bot = ? AND automation = ? AND state = 'due'", [bot, slug]),
    );
    for (const o of open) move(this.#p, t, o.id, 'skipped', { reason });
    openOf(t).afterCommit.push(() => {
      for (const o of open) this.#work.get(o.id)?.abort.abort();
    });
  }
  /** What is at work here ends without a word, and begins again later. */
  #stopWork(): void {
    for (const w of this.#work.values()) w.abort.abort();
  }

  #saw(events: readonly EventRow[]): void {
    if (events.some((e) => e.type === 'system.paused')) this.#stopWork();
    if (events.some((e) => e.type === 'card.seen' || e.type === 'card.updated')) this.#opened(events);
    if (events.some((e) => WAKES_IT.has(e.type))) this.pulse();
  }
  #opened(events: readonly EventRow[], states: readonly OwnerStateRow[] = []): void {
    const store = this.#p.store();
    const found = store.readTx((r) => openedIn(r, events, states));
    if (found.ids.length + found.cards.length > 0)
      queueMicrotask(() => {
        try {
          store.tx((t) => opened(this.#p, t, found));
        } catch (e) {
          this.#p.log().error('scheduler.opened', e);
        }
      });
  }

  pulse(): void {
    if (!this.#open) return;
    if (this.#passing) {
      this.#again = true;
      return;
    }
    this.#passing = true;
    queueMicrotask(() => {
      this.#pass()
        .catch((error: unknown) => {
          this.#p.log().error('scheduler.pass', error);
          this.#wakes.set('retry', this.#p.clock.now() + RETRY_MS, () => this.pulse());
        })
        .finally(() => {
          this.#passing = false;
          if (!this.#again) return;
          this.#again = false;
          this.pulse();
        });
    });
  }

  /** After a sleep it is as after a start: what gave no answer before is asked again at once. */
  #noteSleep(now: number): void {
    if (this.#wakeAt === null || now - this.#wakeAt <= SLEPT_MS) return;
    this.#since = now;
    this.#wakeAt = now;
    this.#unknown.clear();
  }

  async #pass(): Promise<void> {
    const store = this.#p.store();
    const now = this.#p.clock.now();
    // What was missed in a sleep is made up for as it is after a start, one thing at a time (rule 59).
    this.#noteSleep(now);
    // A clock that was put back would otherwise keep everything as missed until it shows that time again.
    if (this.#since > now) this.#since = now;
    this.#wakeAt = null;
    if (store.readTx(isPaused)) return this.#wakes.set('next', null, () => {});
    store.tx((t) => noteWrongClock(t, now));
    const triggerOf = (r: Reader) => (id: AutomationId) => inForce(this.#p, r, id)?.trigger;
    for (const runId of store.readTx((r) => overtakenAsks(r, triggerOf(r)))) this.#p.cancel(runId, NEWER);
    for (const o of store.readTx((r) => outdatedAsks(this.#p, r))) {
      store.tx((t) => tellOutdated(t, o));
      for (const runId of o.runs) this.#p.cancel(runId, OUTDATED);
    }
    for (const runId of store.readTx((r) => trialsOver(this.#p, r))) this.#p.cancel(runId, OUTDATED);
    store.tx((t) => tellQuestions(this.#p, t));
    for (const e of store.readTx(endedRuns)) {
      // Without what others know of it the run is over all the same.
      const more = await this.#askedFor(e).catch((error: unknown): Asked => {
        this.#p.log().error('scheduler.asked', error, { occurrence: e.id });
        return {};
      });
      FAULT: fault('before_occ_settle');
      try {
        store.tx((t) => this.#outcomes.settled(t, e, more));
      } catch (error) {
        this.#broken(e.id, error);
      }
      FAULT: fault('after_occ_settle');
    }
    this.#fireDue();
    const again = await this.#startDue();
    this.#sleep(again);
    await this.#p.runLog.more().catch((e: unknown) => this.#p.log().error('scheduler.run_log', e));
  }

  /** One automation that cannot be judged fails by itself: the others and the reminders go on. */
  #broken(occurrence: string, e: unknown): void {
    this.#p.log().error('scheduler.broken', e, { occurrence });
    this.#p.store().tx((t) => this.#outcomes.broken(t, occurrence, reasonOf(e)));
  }

  /**
   * What fires at once does not wait for a pass, which may be asking others for something: its code begins right after
   * the commit (CHANGES 406). One that finds another of its automation at work is taken up when that ends.
   */
  startNow(id: AutomationId): void {
    queueMicrotask(() => {
      // Nobody waits for this, so whatever is thrown here would end the daemon. The next pass looks at it again.
      try {
        if (!this.#open || this.#p.store().readTx(isPaused)) return;
        const o = this.#waiting().find((x) => x.bot === id.bot && x.slug === id.slug);
        if (o !== undefined) this.#start(o.id);
      } catch (e) {
        this.#p.log().error('scheduler.start_now', e, { automation: nameOf(id) });
        this.pulse();
      }
    });
  }

  /**
   * What becomes of a firing by hand, in the transaction that made it. It is judged as the next pass will, so what the
   * owner is told is what happens and not only that they were heard.
   */
  byHand(t: Tx, id: AutomationId, key: string): Omit<AutomationRunAnswer, 'fired'> {
    const [own] = occurrencesWhere(t, 'bot = ? AND automation = ? AND trigger_key = ?', [
      ...[id.bot, id.slug, key],
    ]);
    if (own === undefined) return { state: 'not' };
    // The same tap once more, after its work has begun.
    if (hasBegun(t, readOccurrence(t, own.foldedInto ?? own.id))) return { state: 'started' };
    const joined = own.foldedInto === undefined ? {} : { joined: true };
    if (isPaused(t))
      return { state: 'waits', ...joined, why: 'You have paused everything. It waits for that.' };
    if (isAtWork(t, id))
      return { state: 'waits', ...joined, why: 'It is at work already. This comes after that.' };
    const head = own.foldedInto ?? own.id;
    const v = this.#look(t, head);
    // Nobody has taken it yet, and until somebody has it can still be stopped or changed.
    if (v.go) return { state: mayWaitForRoom(v.f.a) ? 'next' : 'soon', ...joined };
    const why = v.why === undefined ? {} : { why: v.why };
    return { state: readOccurrence(t, head).state === 'due' ? 'waits' : 'not', ...joined, ...why };
  }

  /** What the end of this run needs of others, who take their time: it is asked for before the transaction. */
  async #askedFor(e: Ended): Promise<Asked> {
    const a = this.#p.store().readTx((r) => {
      const o = readOccurrence(r, e.id);
      const own = inForce(this.#p, r, o);
      return own === null ? null : { bot: o.bot, ...own };
    });
    // Its words are all that it could do, so they are what the owner is shown.
    if (a !== null && a.brief !== true && this.#p.store().readTx((r) => isWithoutTools(r, e.runId))) {
      const all = await new Contexts(this.#p.clock, this.#p.store, this.#p.blobs).said(e.runId);
      const said = all
        .map((texts) => texts.join('\n'))
        .join('\n\n')
        .trim();
      return { said, ...(await this.#offered(e, a)) };
    }
    if (a?.brief === true) return { sections: await askSections(this.#p) };
    return a === null ? {} : this.#offered(e, a);
  }
  async #offered(e: Ended, a: Automation & { bot: string }): Promise<Asked> {
    if (!e.reason.endsWith('.no_request')) return {};
    const at = { bot: a.bot, space: a.delivery.space };
    return { offered: await offeredBudget(this.#p.firstCost(), a, at) };
  }

  // -- What the clock fires

  #fireDue(): void {
    const { clock } = this.#p;
    const store = this.#p.store();
    const [owner, late] = store.readTx((r) => {
      const zone = ownerZone(r);
      const rows = automationsWhere(
        r,
        'enabled = 1 AND next_due_at IS NOT NULL AND (next_due_at <= ? OR (zone IS NOT NULL AND zone <> ?))',
        [clock.now(), zone],
      );
      return [zone, rows];
    });
    for (const { bot, slug } of late) {
      try {
        store.tx((t) => this.#fireOne(t, { bot, slug }, owner));
      } catch (e) {
        this.#p.log().error('scheduler.broken', e, { automation: nameOf({ bot, slug }) });
        store.tx((t) => this.#outcomes.unplanned(t, { bot, slug }));
      }
      FAULT: fault('after_occ_fire');
    }
  }
  #fireOne(t: Tx, id: AutomationId, owner: string): void {
    let s = findAutomation(t, id);
    if (s?.enabled !== true || s.nextDueAt === null) return;
    const now = this.#p.clock.now();
    const a = inForce(this.#p, t, s);
    if (a === null || !isTimed(a.trigger)) {
      // Its file cannot be read any more. A version that can be puts it in order.
      patchStored(t, id, { nextDueAt: null, nextKey: null, zone: null });
      return this.#outcomes.refused(t, s, 'digest', 'unreadable');
    }
    if (s.zone !== null && s.zone !== owner) {
      const waits = { at: s.nextDueAt, key: s.nextKey ?? `t:${s.nextDueAt}` };
      setNext(t, id, a, moved(timesOf(a, a.trigger), waits, owner, now));
      s = { ...s, ...findAutomation(t, id) };
    }
    if (s.nextDueAt === null || s.nextDueAt > now) return;
    // Under a hold nothing is written. When the last one ends, the time that was missed is judged (rule 14).
    if (s.holds.length > 0 || !isBotThere(this.#p, t, s)) return;
    if (a.expiresAt !== undefined && a.expiresAt <= now) return this.#versions.disable(t, id, 'expired');
    const { nextDueAt: dueAt } = s;
    if (!advance(this.#p, t, s, a, owner)) tellLate(this.#p, t, this.#holds, s, a);
    else if (isOneTime(a)) this.#outcomes.tooLate(t, s, a, dueAt);
  }

  // -- What may start

  /** The firings that wait for their turn, one for each automation: the oldest. */
  #waiting(): Occurrence[] {
    return this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT o.*, min(o.due_at) FROM occurrences o
           WHERE o.state = 'due' AND o.started_at IS NULL AND o.due_at <= ? AND NOT ${isBusy('o')}
           GROUP BY o.bot, o.automation ORDER BY o.due_at, o.id`,
        )
        .all([this.#p.clock.now()])
        .map(occurrenceOf),
    );
  }

  /** The one that waits behind this one, of the same automation. */
  #behind(o: Occurrence): Occurrence[] {
    const at = [o.bot, o.slug, this.#p.clock.now(), o.dueAt, o.dueAt, o.id];
    return this.#p.store().readTx((r) =>
      occurrencesWhere(
        r,
        `bot = ? AND automation = ? AND state = 'due' AND started_at IS NULL AND due_at <= ?
             AND (due_at > ? OR (due_at = ? AND id > ?))`,
        at,
        'due_at, id LIMIT 1',
      ),
    );
  }

  /** The time at which something that waits is looked at again. */
  async #startDue(): Promise<number | null> {
    let again: number | null = null;
    let busy: boolean | null = null;
    const later = (at: number): void => void (again = Math.min(again ?? Infinity, at));
    const queue = this.#waiting();
    for (let o = queue.shift(); o !== undefined; o = queue.shift()) {
      const now = this.#p.clock.now();
      const store = this.#p.store();
      let v: Verdict;
      try {
        v = store.tx((t) => this.#look(t, o.id));
      } catch (e) {
        this.#broken(o.id, e);
        continue;
      }
      if (!v.go) {
        if (v.again !== undefined) later(v.again);
        if (v.isAway === true) queue.unshift(...this.#behind(o));
        continue;
      }
      const { a, all } = v.f;
      if (mayWaitForRoom(a)) {
        const isScript = a.script !== undefined || (a.gate !== undefined && 'source' in a.gate);
        if (isScript && [...this.#work.values()].filter((w) => w.isScript).length >= SCRIPTS_AT_ONCE)
          continue;
        busy ??= await this.#isBusy();
        const until = Math.max(o.createdAt, this.#startable(all)) + BUSY_MS;
        if (busy && now < until) {
          later(Math.min(until, now + MINUTE));
          continue;
        }
      }
      this.#start(o.id);
      if (!this.#open) return null;
    }
    return again;
  }
  async #isBusy(): Promise<boolean> {
    try {
      const { loadPerCore, memory } = await this.#p.probe().sample();
      return loadPerCore >= MAX_LOAD || (memory !== undefined && memory.pressure !== NORMAL);
    } catch (e) {
      // Nobody knows, so nothing waits for it.
      this.#p.log().error('scheduler.host_probe', e);
      return false;
    }
  }

  readonly #isCatchUp = (all: readonly Occurrence[]): boolean =>
    all.every((o) => o.dueAt < this.#since && !isByHand(o.key));
  readonly #startable = (all: readonly Occurrence[]): number =>
    this.#isCatchUp(all) ? this.#since + CATCH_UP_MS : 0;

  /** Rules 2, 4, 13, 23, 53 and 59 for one that waits. What will not run any more is settled here. */
  #look(t: Tx, occurrence: string): Verdict {
    const { clock } = this.#p;
    const now = clock.now();
    const o = readOccurrence(t, occurrence);
    if (o.state !== 'due' || o.startedAt !== undefined) return { go: false };
    const s = findAutomation(t, o);
    const all = foldedIn(t, o);
    const skip = (reason: string, why?: string): Verdict => {
      move(this.#p, t, o.id, 'skipped', { reason });
      return { go: false, ...(why === undefined ? {} : { why }) };
    };
    if (s === null) return skip('removed');
    const stale = staleIn(all, s);
    if (stale.length > 0) {
      this.#dropStale(t, s, all, stale);
      return stale.length < all.length ? this.#look(t, occurrence) : { go: false, why: CHANGED_SINCE };
    }
    const j = judge(this.#p, t, s, { isExtra: all.some((x) => isExtra(x.key)) });
    if (!j.ok) return this.#mayNot(t, s, all, j.why, j.digest);
    const { a } = j;
    // Its words may be some that the owner had removed, and that a restore brought back. It is told when the space opens.
    if (isClosedSpace(a.delivery.space))
      return { go: false, why: 'Its space is closed. It waits until that is open.' };
    if (awayOf(t, s, a, triggerKeys(t, a, all)) === 'all') {
      // Its day of being asked about begins anew then, for nobody could be asked meanwhile.
      markKnown(t, all);
      return {
        ...{ go: false, isAway: true },
        why: 'What starts it is switched off here. It waits until that is back.',
      };
    }
    const isManual = all.some((x) => isByHand(x.key));
    // Nobody is asked whether a time still holds, so what has waited for that here had no sandbox.
    if (!isManual && a.trigger.kind === 'cron' && handOn(t, s, all)) {
      this.#unknown.delete(o.id);
      return skip('missed');
    }
    const unknown = this.#unknown.get(o.id);
    if (unknown !== undefined) {
      if (all.length !== unknown.keys.length || all.some((x, i) => x.key !== unknown.keys[i]))
        this.#unknown.delete(o.id);
      else if (now < unknown.until) return { go: false, again: unknown.until, why: unknown.why };
    }
    const dueAt = Math.max(...all.map((x) => x.dueAt));
    if (isImmediate(a.trigger)) {
      if (!isKept(a.trigger) && now - dueAt > IMMEDIATE_MS) return skip('missed');
    } else if (!isManual && !isOnTime(a)) {
      if (this.#isCatchUp(all)) {
        if (now < this.#since + CATCH_UP_MS) return { go: false, again: this.#since + CATCH_UP_MS };
        // The end of the one at work wakes this again.
        if (this.#isCatchingUp(t)) return { go: false };
      }
    }
    if (!isManual && tooLate(a, dueAt, ownerZone(t), now)) {
      // One that a restart had cut off may have left something open.
      if (this.#cutOff(t, { s, a, all }, 'missed')) return { go: false };
      if (a.trigger.kind === 'cron' && all.some((x) => x.unknownSince !== undefined)) {
        this.#outcomes.withoutSandbox(t, { s, a, all });
        return { go: false };
      }
      const gone = skip('missed');
      if (isOneTime(a)) this.#outcomes.tooLate(t, s, a, dueAt);
      return gone;
    }
    const rests = isManual || isOnTime(a) || isImmediate(a.trigger) ? 0 : restsUntil(t, s);
    if (now < rests)
      return { go: false, again: rests, why: 'It failed many times in a row, so it is tried less often.' };
    if (a.brief === true && now < dueAt + WAIT_MS && isGathering(this.#p, t, dueAt))
      return {
        go: false,
        again: dueAt + WAIT_MS,
        why: 'It waits for what the others bring for the morning.',
      };
    let form: Form;
    try {
      form = formOf(a, s.bot, this.#p.taskForm());
    } catch (e) {
      if (!isTaskOver(e)) throw e;
      this.#outcomes.dayOver(t, s, a);
      return { ...this.#mayNot(t, s, all, 'expired'), why: 'The day that it is for is over.' };
    }
    if (form === 'model' && this.#ranToday(t, s, dueAt))
      return skip('once_a_day', 'It has worked today already, and one like this works once a day.');
    // Without a check before it the model is the next thing, so nobody has to be asked first whether it is wanted.
    if (a.prompt !== undefined && a.gate === undefined && a.brief !== true && hadItsDay(t, s, a, now)) {
      const left = skip(DAILY_LIMIT, `It ${dayWords(a)}`);
      countLeftOut(t, this.#holds, { s, a, all }, now);
      return left;
    }
    // The morning card comes without money, too: then code writes all of it.
    if (form !== 'code' && a.brief !== true) {
      const limit = waitsFor(t, { ...s, priority: a.priority }, now);
      if (limit !== null) return { go: false, again: now + LOOK_AGAIN_MS, why: limitWords(limit) };
    }
    return { go: true, f: { s, a, all } };
  }
  /**
   * Another version is in force than the one that somebody started by hand, so nothing of that starts: they had not seen
   * this one. Whatever else waits with it goes on (CHANGES 1362).
   */
  #dropStale(t: Tx, s: Stored, all: readonly Occurrence[], stale: readonly Occurrence[]): void {
    const keys = stale.map((o) => o.key);
    splitOff(t, all, keys);
    // They wait as one now, and it is any of them that stands for the others.
    const due = occurrencesWhere(t, "bot = ? AND automation = ? AND state = 'due'", [s.bot, s.slug]);
    for (const head of due.filter((o) => keys.includes(o.key)))
      move(this.#p, t, head.id, 'skipped', { reason: 'changed_since' });
    this.#outcomes.changedSince(t, s, keys);
  }
  #isCatchingUp(t: Tx): boolean {
    return (
      t
        .prepare(
          `SELECT 1 AS n FROM occurrences o LEFT JOIN runs r ON r.id = o.run_id
           WHERE o.due_at < ? AND substr(o.trigger_key, 1, 2) <> 'n:'
             AND (o.state = 'due' AND o.started_at IS NOT NULL OR o.state = 'running' AND r.state IN ('queued', 'running'))
           LIMIT 1`,
        )
        .get([this.#since]) !== undefined
    );
  }
  /** A prompt alone runs once in a day of its zone, by hand or by the clock. The hours of a day differ (rule 53). */
  #ranToday(t: Tx, s: Stored, dueAt: number): boolean {
    const last = occurrencesWhere(
      t,
      'bot = ? AND automation = ? AND run_id IS NOT NULL AND due_at <= ?',
      [s.bot, s.slug, dueAt],
      'due_at DESC, id DESC LIMIT 1',
    )[0];
    if (last === undefined) return false;
    const zone = ownerZone(t);
    const at = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone);
    return at(last.dueAt).add({ days: 1 }).epochMilliseconds > dueAt;
  }

  #mayNot(t: Tx, s: Stored, all: readonly Occurrence[], why: Refusal, digest?: string): Stays {
    const [o] = all;
    if (o === undefined) return { go: false };
    const waits = why === 'held' || why === 'archived';
    // Of one that a restart had cut off the owner hears now what may stand open, however long this lasts.
    const a = inForce(this.#p, t, s);
    const isTold = a !== null && this.#cutOff(t, { s, a, all }, waits ? 'held' : 'refused');
    // What fired any other is kept until the hold ends, or its bot is back (rule 14).
    if (waits) return { go: false };
    if (!isTold) move(this.#p, t, o.id, 'skipped', { reason: why });
    this.#outcomes.refused(t, s, why, digest);
    return { go: false };
  }

  // -- The work

  #start(occurrence: string): void {
    const store = this.#p.store();
    FAULT: fault('before_occ_start');
    // Judged again: the look at the host took its time.
    let f: Fired | null;
    try {
      f = store.tx((t) => {
        const v = this.#look(t, occurrence);
        if (!v.go) return null;
        keepAsked(this.#p, t, v.f.s, v.f.a);
        return begin(this.#p, t, occurrence) ? v.f : null;
      });
    } catch (e) {
      return this.#broken(occurrence, e);
    }
    FAULT: fault('after_occ_start');
    if (f === null) return;
    const { a, s } = f;
    const abort = new AbortController();
    const ended = Promise.withResolvers<void>();
    const isScript = a.script !== undefined || (a.gate !== undefined && 'source' in a.gate);
    this.#work.set(occurrence, { abort, isScript, ended });
    this.#do(f, occurrence, abort.signal)
      .catch((e: unknown) => {
        // Nothing of it was written, so it is taken up again.
        this.#p.log().error('scheduler.work', e, { automation: nameOf(s) });
        this.#wakes.set(`retry:${occurrence}`, this.#p.clock.now() + RETRY_MS, () => {
          this.#p.store().tx((t) => giveBack(t, occurrence));
          this.pulse();
        });
      })
      .finally(() => {
        this.#work.delete(occurrence);
        ended.resolve();
        this.pulse();
      });
  }

  /** What a try without an answer counts for. A sleep may have come over it, and no pass has seen that yet. */
  #tried(): Tried {
    const now = this.#p.clock.now();
    this.#noteSleep(now);
    return { now, awakeSince: this.#since, isOffline: this.#p.isOffline() };
  }

  /** Nobody could say whether it holds, or its code has no sandbox. It keeps its place, so what comes meanwhile is one with it. */
  #notYet(f: Fired, occurrence: string, noSandbox: boolean): void {
    const tried = this.#tried();
    const waits = this.#p.store().tx((t) => {
      if (readOccurrence(t, occurrence).state !== 'due') return false;
      const s = findAutomation(t, f.s);
      // One that a restart had cut off does not wait a day with a door that may stand open.
      if (this.#cutOff(t, { ...f, s: s ?? f.s }, 'not_known')) return false;
      const isOn = s?.enabled === true && s.holds.length === 0;
      if (isOn) {
        const now = { ...f, s };
        const isWaiting = noSandbox
          ? this.#outcomes.noSandbox(t, now, tried)
          : this.#outcomes.notKnown(t, now, tried);
        if (!isWaiting) return false;
      }
      giveBack(t, occurrence);
      return true;
    });
    if (!waits) {
      this.#unknown.delete(occurrence);
      // A model may have it now.
      const threadId = this.#p
        .store()
        .readTx((r) =>
          readOccurrence(r, occurrence).state === 'running' ? findAutomation(r, f.s)?.threadId : null,
        );
      if (threadId != null) this.#p.notify(threadId);
      return;
    }
    // Less and less often.
    const { times } = this.#unknown.get(occurrence) ?? { times: 0 };
    const until = tried.now + Math.min(MINUTE * 2 ** times, LONGEST_UNKNOWN_MS);
    const why = noSandbox ? NO_SANDBOX : NO_ANSWER;
    this.#unknown.set(occurrence, { until, why, times: times + 1, keys: f.all.map((o) => o.key) });
  }

  async #do(f: Fired, occurrence: string, signal: AbortSignal): Promise<void> {
    let found: WorkResult;
    try {
      found = await doWork(this.#p, f.s, f.a, f.all, signal);
    } catch (error) {
      found = { is: 'failed', error };
    }
    if (found.is === 'failed' && !signal.aborted)
      this.#p.log().error('scheduler.failed', found.error, { automation: nameOf(f.s) });
    const store = this.#p.store();
    if (found.is === 'held') this.#unknown.delete(occurrence);
    const isUnsafe = found.is === 'job' && found.toldIfStopped === true;
    if (found.is === 'held' || (signal.aborted && !isUnsafe))
      return void store.tx((t) => {
        // After a pause nobody may be there who goes on with it, so what may stand open is told now.
        if (!signal.aborted || !isPaused(t) || !this.#cutOff(t, f, 'held')) giveBack(t, occurrence);
      });
    if (found.is === 'unknown') return this.#notYet(f, occurrence, 'noSandbox' in found);
    this.#unknown.delete(occurrence);
    const tried = this.#tried();
    FAULT: fault('before_occ_answer');
    const threadId = store.tx((t) => {
      const [o, s] = [readOccurrence(t, occurrence), findAutomation(t, f.s)];
      if (o.state !== 'due') return null;
      // Somebody stopped it meanwhile, so nothing that it found is told, but for what is not safe now.
      if (s?.enabled !== true || s.holds.length > 0) {
        const over = s === null ? 'removed' : s.enabled ? 'held' : 'disabled';
        if (found.is === 'job' && found.toldIfStopped === true)
          return this.#outcomes.found(t, { ...f, s: s ?? f.s }, { ...found, over }, tried);
        if (this.#cutOff(t, { ...f, s: s ?? f.s }, over, found.later)) return null;
        if (s?.enabled === true && s.holds.every((h) => isOfAccount(h.cause)) && hasNews(found))
          return this.#outcomes.heldMeanwhile(t, { ...f, s }, found, tried);
        // A hold after the work began must not replay it. Only the keys it left out still wait.
        if (over === 'held' && found.later?.length) splitOff(t, f.all, found.later);
        move(this.#p, t, o.id, 'skipped', { reason: over });
        return null;
      }
      const now = { ...f, s };
      // It had asked for something before a restart, or before it broke, and has no word of its own on that.
      if (found.is === 'gone' && this.#cutOff(t, now, 'changed', found.later)) return null;
      if (found.is === 'failed' && this.#cutOff(t, now, 'failed', found.later)) return null;
      const runId =
        found.is === 'failed'
          ? this.#outcomes.failed(t, now, reasonOf(found.error), tried, found)
          : this.#outcomes.found(t, now, found, tried);
      return runId === null ? null : (findAutomation(t, s)?.threadId ?? null);
    });
    FAULT: fault('after_occ_answer');
    if (threadId !== null) this.#p.notify(threadId);
  }

  /**
   * What had begun and does not go on leaves word of what is not safe because of that. False: there is nothing to say.
   * `later`: the keys that wait for themselves.
   */
  #cutOff(t: Tx, f: Fired, over: Over, later: readonly string[] = []): boolean {
    const [o] = f.all;
    const left = o === undefined ? null : (findJob(f.a.job?.runner ?? '')?.cutOff?.(t, o) ?? null);
    if (left === null) return false;
    this.#outcomes.found(t, f, { is: 'job', ...left, toldIfStopped: true, over, later }, this.#tried());
    return true;
  }

  // -- Sleep

  /**
   * One timer, for the nearest time at which something is due. Without one, none, but while something is at work the clock
   * is looked at all the same: a sleep that comes over it would go unnoticed.
   */
  #sleep(again: number | null): void {
    const { clock } = this.#p;
    const next = this.#p.store().readTx((r) => {
      const times = automationsWhere(r, "enabled = 1 AND next_due_at IS NOT NULL AND holds = '[]'")
        .filter((s) => isBotThere(this.#p, r, s))
        .map((s) => s.nextDueAt ?? Infinity);
      const due = r
        .prepare("SELECT min(due_at) AS at FROM occurrences WHERE state = 'due' AND due_at > ?")
        .get([clock.now()])?.['at'];
      return Math.min(...times, typeof due === 'number' ? due : Infinity, again ?? Infinity);
    });
    const isIdle = next === Infinity && this.#work.size === 0;
    const at = isIdle ? null : Math.min(next, clock.now() + LOOK_AGAIN_MS);
    this.#wakeAt = at;
    this.#wakes.set('next', at, () => this.pulse());
  }
}

/** Code may wait a little for a quieter Mac (rule 59). */
const mayWaitForRoom = (a: Automation): boolean =>
  (a.prompt === undefined || a.gate !== undefined) && !isOnTime(a) && !isImmediate(a.trigger);
const limitWords = (limit: LimitName | 'clock'): string =>
  `It waits for ${limit === 'clock' ? '' : 'room under '}${LIMITS[limit]}.`;

/** Somebody has it: its code is at work, or its run was taken up. What only waits in a line has not begun. */
function hasBegun(r: Reader, o: Occurrence): boolean {
  const run = o.runId === undefined ? null : findRun(r, o.runId);
  if (run !== null) return run.generation > 0;
  return o.startedAt !== undefined && o.state !== 'skipped';
}
const NO_ANSWER = 'Its check gave no answer. It is asked again soon.';
const NO_SANDBOX = 'The sandbox for its code is off for now. It is tried again soon.';
/** Something that the owner is to hear of, or that a model is to look at. */
const hasNews = (found: WorkResult): found is Extract<WorkResult, { is: 'gate' | 'job' }> =>
  found.is === 'gate'
    ? found.wake
    : found.is === 'job' && (found.wake !== undefined || found.result === 'report');
const CHANGED_SINCE = 'It has changed since you tapped, so it did not start.';

/** Work for one time. A reminder of one time comes late, and says so itself (rule 51). */
const isOneTime = (a: Automation): boolean => a.trigger.kind === 'once' && !isOnTime(a);

function reasonOf(e: unknown): string {
  if (!(e instanceof XinuError)) return 'error';
  const reason = e.details?.['reason'];
  return typeof reason === 'string' ? reason : e.code;
}
