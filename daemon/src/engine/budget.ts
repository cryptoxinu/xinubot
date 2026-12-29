import { orderedRoutine, orderedWork } from '../unlock/ordered-work.ts';
import type { MandateLeft, NoticeAction, UsageQuery } from '@xinu/proto';
import { randomUUID } from 'node:crypto';
import { XinuError } from '../errors.ts';
import { isSilent } from '../policy/host-view.ts';
import { inForce, readMandate } from '../policy/mandates/rows.ts';
import { ceilingOf, findItem, runLimit } from '../policy/signed-items.ts';
import { type Tx, openOf } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { fault } from './fault.ts';
import { putNotice } from './health.ts';
import { claimants, claimingLeg, letGo, restSince, setClaim } from './legs.ts';
import { legOf } from './limits.ts';
import { beganAll, isBelow, isNews } from './links.ts';
import { OF_ACTIVE, findRun, isActive, readRun } from './rows.ts';
import { pushInput, storedInputs, writeInputs } from './run-states.ts';
import type { Budget, LimitName, NewUsage, Refusal, Reservation, Run, UsageReport } from './types.ts';
import {
  ALL,
  QUIET,
  type Scope,
  UNATTENDED,
  ofAutomation,
  held,
  kept,
  ofBot,
  ofMandate,
  ofTree,
  settled,
  spent,
} from './usage.ts';
import { usageReport } from './report.ts';
import { ratioOf, usedSince } from './usage-months.ts';
import { limitHooks } from './registry.ts';
import {
  type Doubt,
  type StoredPeriod,
  attendedTime,
  beganBoth,
  isSetBack,
  openPeriods,
  periodAt,
  periodsNow,
} from './periods.ts';
import { noteWrongClock } from './wrong-clock.ts';
import type { Period } from './zone.ts';

type Reader = Pick<Tx, 'prepare'>;

export const UNATTENDED_SHARE = 60;
const NOTICE_MARK = 80;
const UNREAD = 'limits_unread:';
const PRIORITY_MARK = { low: 80, normal: 90 } as const;
/** Quiet work leaves this much of every limit that the owner's own answers count under. */
const LEFT_BY_QUIET = 0.2;

/** One limit as it stands for one request. */
export interface Limit {
  name: LimitName;
  /** What it is a limit of, with the time it covers: the notice goes out once for each. */
  scope: string;
  money: Scope;
  ceiling: number;
  /** Nobody knows what was spent in its time, so it counts as used up for work that nobody attends. */
  unsure?: Doubt;
  /** Of a limit of one run: what is told of it stays with those who may see that thread (R-127). */
  threadId?: string;
  /** What a run below another one was given: that one hears of its end, and the owner is not asked to raise it. */
  isPart?: boolean;
}

/** `inTime`: only what holds for a day or a month is looked at. */
interface Asked {
  quiet?: boolean;
  inTime?: boolean;
}
type InTime = Period & Partial<Pick<StoredPeriod, 'unsure'>>;
const doubted = ({ unsure }: InTime): Pick<Limit, 'unsure'> => (unsure == null ? {} : { unsure });
const above = (r: Reader, run: Run): Run | null =>
  run.id === run.rootId || run.parentId === undefined ? null : findRun(r, run.parentId);
/** The runs whose reserved money this one works with: its own, and that of each one above it. */
function lineOf(r: Reader, run: Run): string[] {
  const ids: string[] = [];
  for (let up: Run | null = run; up !== null; up = above(r, up)) ids.push(up.id);
  return ids;
}
/**
 * What this run may still take of today: less what is spent, and what others keep. Null: a request of no run, for which
 * all of them are others. Without a limit for the day, no end.
 */
export function leftToday(r: Reader, run: Run | null, now: number): number {
  const day = ceilingOf(r, 'day');
  if (day === null) return Infinity;
  const today = { ...ALL, period: periodsNow(r, now, run?.attended).day };
  return Math.max(0, day - spent(r, today) - kept(r, today, run === null ? [] : lineOf(r, run)));
}

/** What long work waits for that may go on and finds no free worker. Its card stays, for the money may go meanwhile. */
export const PLACE = 'place';
/** Whether a run waits for money, or with a card that says how much is left. */
const waitsForMoney = (r: Reader): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM runs WHERE ${OF_ACTIVE} state = 'needs_owner' AND needs = 'limit'
         AND wait_ref IN ('budget', 'deadline', 'no_progress', '${PLACE}') LIMIT 1`,
    )
    .get() !== undefined;

/** In which leg the long work is that this run is, or that stands above it. */
const legAbove = (r: Reader, run: Run): number | null =>
  lineOf(r, run).flatMap((id) => readRun(r, id).leg ?? [])[0] ?? null;

/** The limits of the whole system, as far as the owner has set them. */
export function systemLimits(r: Reader, day: InTime, month: InTime): Limit[] {
  const monthly = ceilingOf(r, 'month');
  const of = (name: LimitName, period: InTime, money: Scope, ceiling: number | null): Limit[] =>
    ceiling === null
      ? []
      : [
          {
            ...{ name, scope: `${name}:${period.name}`, money: { ...money, period }, ceiling },
            ...doubted(period),
          },
        ];
  return [
    ...of('day', day, ALL, ceilingOf(r, 'day')),
    ...of('month', month, ALL, monthly),
    ...of('unattended_day', day, UNATTENDED, ceilingOf(r, 'unattended_day')),
    ...of(
      ...(['unattended_month', month, UNATTENDED] as const),
      monthly === null ? null : Math.floor((monthly * UNATTENDED_SHARE) / 100),
    ),
  ];
}

/** The balance of a mandate: a limit of its own, inside those of the system and never above them (R-157). */
export function mandateLimits(r: Reader, id: string, day: StoredPeriod, month: StoredPeriod): Limit[] {
  const { modelDayMicro, modelMonthMicro } = readMandate(r, id).balance;
  const of = (name: LimitName, period: StoredPeriod, ceiling: number): Limit => ({
    ...{ name, scope: `${name}:${id}:${period.name}`, money: { ...ofMandate(id), period }, ceiling },
    ...doubted(period),
  });
  return [of('mandate_day', day, modelDayMicro), of('mandate_month', month, modelMonthMicro)];
}

/** What is left under a mandate: less what is settled and held, under whichever limit is the tightest (rule 28). */
export function mandateLeft(r: Reader, id: string, now: number): MandateLeft & { decides: LimitName } {
  const { day, month } = periodsNow(r, now);
  const { bot, everyday } = readMandate(r, id);
  const all = [
    // The everyday one has no amount of its own.
    ...(everyday ? [] : mandateLimits(r, id, day, month)),
    ...botLimit(r, bot, day),
    // What the owner began in a talk is no work without them, and only that stands under the everyday one.
    ...systemLimits(r, day, month).filter((l) => !everyday || !isUnattended(l.name)),
  ];
  const left = (l: Limit): number => Math.max(0, l.ceiling - usedOf(r, l, everyday));
  const least = (from: readonly Limit[]): Limit | undefined =>
    from.reduce<Limit | undefined>((a, l) => (a === undefined || left(l) < left(a) ? l : a), undefined);
  const isDay = (l: Limit): boolean => l.name === 'bot_day' || l.name.endsWith('day');
  const [days, months] = [least(all.filter(isDay)), least(all.filter((l) => !isDay(l)))];
  // Until the owner has set both limits of the system, nothing that costs money goes out.
  const isSet = ceilingOf(r, 'day') !== null && ceilingOf(r, 'month') !== null;
  const monthMicro = !isSet || months === undefined ? 0 : left(months);
  return {
    ...{ dayMicro: !isSet || days === undefined ? 0 : Math.min(left(days), monthMicro), monthMicro },
    heldMicro: held(r, ofMandate(id)) + kept(r, ofMandate(id)),
    decides: isSet ? (least(all)?.name ?? 'day') : ceilingOf(r, 'day') === null ? 'day' : 'month',
  };
}
/** `isKnown`: what is known counts, for the owner is there. `line`: what these runs keep is no money of others. */
function usedOf(r: Reader, l: Limit, isKnown = false, line: readonly string[] = []): number {
  const used = spent(r, l.money) + kept(r, l.money, line);
  return l.unsure !== undefined && !isKnown ? Math.max(l.ceiling, used) : used;
}
const botLimit = (r: Reader, bot: string, day: InTime): Limit[] => {
  const ceiling = ceilingOf(r, `bot_day:${bot}`);
  if (ceiling === null) return [];
  return [
    {
      ...{ name: 'bot_day', scope: `bot_day:${bot}:${day.name}`, ceiling },
      money: { ...ofBot(bot), period: day },
      ...doubted(day),
    },
  ];
};

/** What an automation may spend in a day: what its version says, unless the owner signed another limit for it. */
function automationLimit(r: Reader, bot: string, slug: string, day: InTime): Limit[] {
  const row = r.prepare('SELECT per_day_micro FROM automations WHERE bot = ? AND slug = ?').get([bot, slug]);
  const name = `automation:${bot}/${slug}`;
  const ceiling = ceilingOf(r, name) ?? (row === undefined ? null : Number(row['per_day_micro']));
  if (ceiling === null) return [];
  const money = { ...ofAutomation(bot, slug), period: day };
  return [{ name: 'automation', scope: `${name}:${day.name}`, money, ceiling, ...doubted(day) }];
}
const markOf = (priority: unknown): 80 | 90 | 100 =>
  priority === 'low' || priority === 'normal' ? PRIORITY_MARK[priority] : 100;
/**
 * The limit for which work of an automation waits before it begins: one that is reached, or stands at the mark of its
 * priority (rule 23 of L19). Null: it may begin.
 */
export function waitsFor(
  r: Reader,
  a: { bot: string; slug: string; mandateId: string | null; priority: string },
  now: number,
): LimitName | 'clock' | null {
  if (isSetBack(r, now) && !orderedRoutine(r, a.bot, a.slug)) return 'clock';
  const { day, month } = periodsNow(r, now, false);
  for (const name of ['day', 'month'] as const) if (ceilingOf(r, name) === null) return name;
  const all = [
    ...automationLimit(r, a.bot, a.slug, day),
    ...(a.mandateId === null ? [] : mandateLimits(r, a.mandateId, day, month)),
    ...botLimit(r, a.bot, day),
    ...systemLimits(r, day, month),
  ];
  const mark = markOf(a.priority);
  return all.find((l) => l.unsure !== undefined || usedOf(r, l) * 100 >= l.ceiling * mark)?.name ?? null;
}

/**
 * Money (R-070, R-071). The worst case of a request is held before it goes out, in one transaction against every limit
 * it counts under, so that what is spent and what is held together never pass one.
 */
export class Budgets implements Budget {
  readonly #e: Engine;
  readonly #ratios = new Map<string, number | null>();
  /** Holds that this process counted in full because their run ended before anybody said what became of them. */
  readonly #left = new Set<string>();

  constructor(e: Engine) {
    this.#e = e;
  }

  #periods(r: Reader, at: number): { day: StoredPeriod; month: StoredPeriod } {
    return { day: periodAt(r, 'day', at), month: periodAt(r, 'month', at) };
  }
  /** The time by which the money of this run counts: that of the clock, unless it was set back. */
  #now(r: Reader, run: Run): number {
    return periodsNow(r, this.#e.clock.now(), run.attended).at;
  }

  /** Every limit that a request of this run at that time counts under, the narrowest first. */
  #limits(r: Reader, run: Run, at: number, quiet = false): Limit[] {
    const { day, month } = this.#periods(r, at);
    const found: Limit[] = [];
    for (let up: Run | null = quiet ? null : run; up !== null; up = above(r, up)) {
      // What tells of an end has nothing of its own: it goes on with the money of its root.
      if (isNews(up)) continue;
      found.push({
        ...{ name: 'run', scope: `run:${up.id}`, money: ofTree(up.id), ceiling: runLimit(r, up) },
        ...{ threadId: up.threadId, ...(isBelow(up) ? { isPart: true } : {}) },
      });
    }
    const root = beganAll(r, run);
    // Quiet work is learning, not the work that an automation or a mandate has its money for.
    if (root.automation !== undefined && !quiet)
      found.push(...automationLimit(r, root.bot, root.automation, day));
    if (run.mandate !== undefined && !quiet) found.push(...mandateLimits(r, run.mandate, day, month));
    found.push(...botLimit(r, run.bot, day));
    return [
      ...found,
      ...systemLimits(r, day, month).filter((l) => quiet || !run.attended || !isUnattended(l.name)),
    ];
  }

  /** The share of a limit at which this run stops, by the priority of its automation. */
  #mark(r: Reader, run: Run): 80 | 90 | 100 {
    const root = beganAll(r, run);
    if (root.automation === undefined) return 100;
    const row = r
      .prepare('SELECT priority FROM automations WHERE bot = ? AND slug = ?')
      .get([root.bot, root.automation]);
    return markOf(row === undefined ? 'normal' : row['priority']);
  }

  /** Why a request of this size may not go out at that time; null when it may. */
  #refusal(r: Reader, run: Run, amount: number, at: number, o: Asked = {}): Refused | null {
    return this.#refusals(r, run, amount, at, o)[0] ?? null;
  }
  /**
   * Every limit that has no room for a request of this size at that time, the narrowest first. What lets nothing through,
   * whatever is left, stands alone.
   */
  #refusals(
    r: Reader,
    run: Run,
    amount: number,
    at: number,
    { quiet = false, inTime = false }: Asked = {},
  ): Refused[] {
    // Quiet work of a talk has the money of unattended work, but is as sure as the talk: what the owner says is read on
    // the day they say it, or never as well.
    const here = run.attended;
    // What depends on the time waits until it is known (rule 26 of L42).
    if (!here && isSetBack(r, this.#e.clock.now()) && !orderedWork(r, run))
      return [{ ok: false, limit: 'unattended_day', scope: CLOCK, spent: 0, ceiling: 0 }];
    // Work of a mandate that was stopped, or has ended, asks nobody for anything more, free or not.
    if (run.mandate !== undefined && !quiet && !inForce(r, run.mandate, at))
      return [{ ok: false, limit: 'mandate_day', scope: `${OVER}:${run.mandate}`, spent: 0, ceiling: 0 }];
    if (amount === 0) return [];
    // Until the owner has set both, nothing that costs money goes out.
    for (const name of ['day', 'month'] as const) {
      if (ceilingOf(r, name) !== null) continue;
      // It is set, and nobody can say whether it is the newest. Each day the owner hears of that once.
      const isUnread = isSilent(r) && findItem(r, 'limit', name) !== null;
      const scope = isUnread ? `${UNREAD}${this.#periods(r, at).day.name}` : name;
      return [{ ok: false, limit: name, scope, spent: 0, ceiling: 0 }];
    }
    const found: Refused[] = [];
    const mark = quiet ? 100 : this.#mark(r, run);
    // Quiet work is no part of the leg, so it takes nothing of what that keeps.
    const line = quiet ? [] : lineOf(r, run);
    for (const l of this.#limits(r, run, at, quiet)) {
      if (inTime && l.money.period === undefined) continue;
      const now = usedOf(r, l, here, line);
      const refused = {
        ...{ ok: false as const, limit: l.name, scope: l.scope, spent: now, ceiling: l.ceiling },
        ...(l.threadId === undefined ? {} : { threadId: l.threadId }),
        ...(l.isPart === undefined ? {} : { isPart: true }),
      };
      const most = quiet && !isUnattended(l.name) ? l.ceiling * (1 - LEFT_BY_QUIET) : l.ceiling;
      if (l.unsure !== undefined && !here)
        found.push({ ...refused, scope: `${l.scope}:unsure`, unsure: l.unsure });
      else if (now + amount > most) found.push(refused);
      else if (mark !== 100 && now * 100 >= l.ceiling * mark) found.push({ ...refused, mark });
    }
    return found;
  }

  hasRoom(r: Reader, runId: string, amount: number): boolean {
    return this.refusal(r, runId, amount) === null;
  }
  /** Which limit has no room for this much more, if one has none. */
  refusal(r: Reader, runId: string, amount: number): Refused | null {
    return this.refusals(r, runId, amount)[0] ?? null;
  }
  /** All of them, the narrowest first. */
  refusals(r: Reader, runId: string, amount: number): Refused[] {
    const run = readRun(r, runId);
    return this.#refusals(r, run, amount, this.#now(r, run));
  }

  /** Since when the day and the month run that hold for this run now. */
  #since(r: Reader, run: Run, now: number): number {
    return beganBoth(periodsNow(r, now, run.attended));
  }
  /** What the leg under way may still cost. */
  restOf(r: Reader, run: Run): number {
    return restSince(r, run, this.#since(r, run, this.#e.clock.now()));
  }
  /**
   * Gives the leg under way its claim for the day and the month of now, or says which limit has no room for that. One that
   * has it already keeps it, and a run without such a leg needs none.
   */
  claim(t: Tx, run: Run, now = this.#e.clock.now()): Refused | null {
    const leg = claimingLeg(t, run);
    const since = this.#since(t, run, now);
    if (leg === null || leg.claimFrom === since) return null;
    const rest = restSince(t, run, since);
    // The limit of the run itself is looked at with each of its requests.
    const no =
      rest === 0 ? null : this.#refusal(t, run, rest, periodsNow(t, now, run.attended).at, { inTime: true });
    if (no !== null) return no;
    openPeriods(t, now, run.attended);
    setClaim(t, run.id, since);
    return null;
  }
  /**
   * The one act in which claims are given out anew: all that are of an earlier day or month go first, so that none of them
   * stands in the way of another, and then each leg under way gets one, in the order in which the legs were opened. Whoever
   * lets something out calls it before. `all`: at a start, when nothing says that the limits are still what they were.
   */
  renew(t: Tx, { now = this.#e.clock.now(), all = false }: { now?: number; all?: boolean } = {}): void {
    const runs = claimants(t).map((id) => readRun(t, id));
    for (const run of runs) if (all || this.#isOld(t, run, now)) letGo(t, run.id);
    for (const run of runs) this.claim(t, run, now);
  }
  #isOld(r: Reader, run: Run, now: number): boolean {
    const from = claimingLeg(r, run)?.claimFrom;
    return from !== undefined && from !== this.#since(r, run, now);
  }
  /** Whether a leg under way has no claim for the day and the month of now. */
  isStale(r: Reader): boolean {
    const now = this.#e.clock.now();
    return claimants(r).some((id) => {
      const run = readRun(r, id);
      return claimingLeg(r, run)?.claimFrom !== this.#since(r, run, now);
    });
  }

  /** As a run's `state_reason`: only a refusal after a request has gone out counts as reaching a budget (L19a). */
  reasonFor(r: Reader, runId: string, limit: string): string {
    const sent = r.prepare('SELECT 1 AS n FROM usage WHERE run_id = ? LIMIT 1').get([runId]);
    return sent === undefined ? `${limit}.no_request` : limit;
  }

  /** What the run's worker calls: refused once the run went on without it. */
  forRun(runId: string, gen: number): Budget {
    return {
      reserve: (q) => {
        if (q.runId !== runId) throw new XinuError('invalid_argument', 'the request is of another run');
        return this.#reserve(q, (t) => void this.#e.fence.run(t, runId, gen));
      },
      settle: (id, usage) =>
        this.#settle(id, usage, (t) => {
          const of = t.prepare('SELECT run_id FROM reservations WHERE id = ?').get([id])?.['run_id'];
          if (of !== runId) throw new XinuError('invalid_argument', 'the reservation is of another run');
          // That nothing was sent stays true, whoever has the run by now.
          if (usage !== null) this.#e.fence.run(t, runId, gen, { ending: true });
        }),
      ratio: (p, m) => this.ratio(p, m),
      report: (deviceId, asked) => this.report(deviceId, asked),
      quiet: () => this.quiet(),
      beside: () => this.beside(),
    };
  }

  beside(): Pick<Budget, 'reserve' | 'settle' | 'ratio'> {
    return {
      reserve: (q) => this.#reserve(q, () => undefined, 'beside'),
      settle: (id, usage) => this.settle(id, usage),
      ratio: (p, m) => this.ratio(p, m),
    };
  }

  quiet(): Pick<Budget, 'reserve' | 'settle' | 'ratio'> {
    return {
      reserve: (q) => this.#reserve({ ...q, stepId: `${QUIET}${q.stepId}` }, () => undefined),
      settle: (id, usage) => this.settle(id, usage),
      ratio: (p, m) => this.ratio(p, m),
    };
  }

  /** Nobody is left to settle what is held for a run that has ended. */
  reserve(q: Reservation): { ok: true; id: string } | Refusal {
    return this.#reserve(q, (t) => {
      if (!isActive(readRun(t, q.runId).state)) throw new XinuError('conflict', 'the run has ended');
    });
  }

  #reserve(
    q: Reservation,
    check: (t: Tx) => void,
    mode: 'run' | 'beside' = 'run',
  ): { ok: true; id: string } | Refusal {
    FAULT: fault('before_reserve_commit');
    const answer = this.#e.store.tx((t) => {
      check(t);
      return this.reserveIn(t, q, mode);
    });
    FAULT: fault('after_reserve_commit');
    return answer;
  }

  /**
   * In the caller's transaction. A refusal of the run writes its notice. The request is checked,
   * named and counted in the same day also when midnight passes meanwhile.
   */
  reserveIn(t: Tx, q: Reservation, mode: 'run' | 'beside' = 'run'): { ok: true; id: string } | Refusal {
    if (!isAmount(q.amountMicro) || !Number.isInteger(q.priceVersion))
      throw new XinuError('price_unknown', 'a request without a price is not made');
    const run = readRun(t, q.runId);
    const quiet = isQuiet(q.stepId);
    const moment = this.#e.clock.now();
    const open = openPeriods(t, moment, run.attended);
    const { at: now } = open;
    this.renew(t, { now: moment });
    // Its own next request waits until its leg has its claim. One of a run below it needs only room for itself.
    const no =
      this.#refusal(t, run, q.amountMicro, now, { quiet }) ??
      (mode === 'beside' || quiet || q.amountMicro === 0 ? null : this.claim(t, run, moment));
    if (no !== null) {
      // A second opinion explains its own refusal. The run it counts against may already have ended.
      if (mode === 'run') this.#reached(t, run, no);
      // Long work waits with it, whoever began it.
      if (mode === 'run' && (run.attended || legOf(run) > 1) && !quiet) {
        writeInputs(
          t,
          run.id,
          storedInputs(t, run.id).filter((i) => i.kind !== 'limit'),
        );
        pushInput(t, run, { kind: 'limit', limit: no.limit, amountMicro: q.amountMicro });
      }
      const { ok, limit, spent: gone, ceiling, mark } = no;
      return { ok, limit, spent: gone, ceiling, ...(mark === undefined ? {} : { mark }) };
    }
    if (run.attended && q.amountMicro > 0) this.#doubted(t, run, open);
    const id = `rsv_${randomUUID()}`;
    t.prepare(
      `INSERT INTO reservations (id, run_id, step_id, attempt, limits, amount_micro, price_version, provider, model,
         profile, request_bytes, leg, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?)`,
    ).run([
      ...[
        id,
        q.runId,
        q.stepId,
        q.attempt,
        JSON.stringify(this.#limits(t, run, now, quiet).map((l) => l.scope)),
      ],
      ...[q.amountMicro, q.priceVersion, q.provider ?? null, q.model ?? null, q.profile ?? null],
      ...[q.requestBytes ?? null, quiet ? null : legAbove(t, run), now],
    ]);
    return { ok: true, id };
  }

  settle(id: string, usage: NewUsage | null): void {
    this.#settle(id, usage, () => undefined);
  }

  #settle(id: string, usage: NewUsage | null, check: (t: Tx) => void): void {
    FAULT: fault('before_settle_commit');
    this.#e.store.tx((t) => {
      check(t);
      this.settleIn(t, id, usage);
    });
    FAULT: fault('after_settle_commit');
  }

  /** Closes a reservation, once: a late or repeated result finds it closed and changes nothing. */
  settleIn(t: Tx, id: string, usage: NewUsage | null): void {
    // A bill below zero would make room under every limit.
    if (usage !== null && ![usage.costMicro, usage.assumedFreeMicro ?? 0].every(isAmount))
      throw new XinuError('invalid_argument', 'a cost is a whole number and not below zero');
    const row = t.prepare("SELECT * FROM reservations WHERE id = ? AND state = 'held'").get([id]);
    if (row === undefined) {
      if (usage === null && this.#left.has(id)) return this.#takeBack(t, id);
      return this.#e.log.info('engine.late_usage', { reservation: id });
    }
    this.#left.delete(id);
    t.prepare('UPDATE reservations SET state = ?, settled_at = ? WHERE id = ?').run([
      ...[usage === null ? 'released' : 'settled', this.#e.clock.now(), id],
    ]);
    this.#wake(t);
    if (usage === null) return;
    const run = readRun(t, String(row['run_id']));
    const quiet = isQuiet(String(row['step_id']));
    // Counted where the request began, whenever its answer came.
    const { day, month } = this.#periods(t, Number(row['created_at']));
    t.prepare(
      `INSERT INTO usage (id, run_id, step_id, attempt, reservation_id, bot, space, source, automation, provider, model,
         profile, input, cached_read, cache_write, output, units, request_bytes, cost_micro, estimated,
         assumed_free_micro, created_at, mandate, attended, period_day, period_month)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[`use_${randomUUID()}`, run.id, String(row['step_id']), Number(row['attempt']), id],
      ...[run.bot, run.space, run.source, run.automation ?? null, usage.provider, usage.model],
      ...[
        row['profile'] ?? null,
        usage.input,
        usage.cachedRead,
        usage.cacheWrite,
        usage.output,
        JSON.stringify(usage.units),
      ],
      ...[usage.requestBytes, usage.costMicro, usage.estimated ? 1 : 0],
      ...[usage.assumedFreeMicro ?? null, Number(row['created_at'])],
      ...[quiet ? null : (run.mandate ?? null), run.attended && !quiet ? 'yes' : 'no', day.name, month.name],
    ]);
    if (!quiet)
      t.prepare('UPDATE runs SET spent_micro = spent_micro + ? WHERE id = ?').run([usage.costMicro, run.id]);
    this.#ratios.delete(`${usage.provider} ${usage.model}`);
    this.#recorded(t, run, usage.costMicro);
    // Under the limits of the day and the month in which it counts, which may be over.
    this.#warn(t, run, quiet, Number(row['created_at']));
    this.#creditNotice(t, usage.provider);
  }

  /** After a bill, or a hold that ended without one: work that waits for money may have room now, and its card says so. */
  #wake(t: Tx): void {
    if (waitsForMoney(t)) openOf(t).afterCommit.push(() => this.#e.queue.pulse());
  }

  /** The proof that nothing was sent came after its hold had been counted in full: it cost nothing after all. */
  #takeBack(t: Tx, id: string): void {
    const row = t.prepare('SELECT run_id, cost_micro FROM usage WHERE reservation_id = ?').get([id]);
    this.#left.delete(id);
    if (row === undefined) return;
    const run = readRun(t, String(row['run_id']));
    t.prepare('DELETE FROM usage WHERE reservation_id = ?').run([id]);
    t.prepare("UPDATE reservations SET state = 'released' WHERE id = ?").run([id]);
    t.prepare('UPDATE runs SET spent_micro = spent_micro - ? WHERE id = ?').run([
      Number(row['cost_micro']),
      run.id,
    ]);
    this.#recorded(t, run, 0);
    this.#wake(t);
  }

  #recorded(t: Tx, run: Run, costMicro: number): void {
    const { day, month } = this.#periods(t, this.#now(t, run));
    t.append({
      ...{ type: 'usage.recorded', threadId: run.threadId },
      payload: {
        ...{ runId: run.id, costMicro },
        totals: {
          runMicro: settled(t, ofTree(run.id)),
          botDayMicro: settled(t, { ...ofBot(run.bot), period: day }),
          dayMicro: settled(t, { ...ALL, period: day }),
          monthMicro: settled(t, { ...ALL, period: month }),
        },
      },
    });
  }

  /**
   * What a worker that is gone has left open: its request may have gone out, so all of it counts (R-070). Quiet work goes
   * on when its run ends, so what it holds is left over only at a start.
   */
  settleLeft(t: Tx, runId?: string): number {
    const open = t
      .prepare(
        `SELECT id, amount_micro, provider, model, request_bytes FROM reservations WHERE state = 'held' ${runId === undefined ? '' : `AND run_id = ? AND step_id NOT GLOB '${QUIET}*'`}`,
      )
      .all(runId === undefined ? [] : [runId]);
    for (const r of open) {
      const id = String(r['id']);
      this.settleIn(t, id, {
        ...{ provider: String(r['provider'] ?? 'unknown'), model: String(r['model'] ?? 'unknown') },
        ...{ input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} },
        ...{ requestBytes: Number(r['request_bytes'] ?? 0), costMicro: Number(r['amount_micro']) },
        estimated: true,
      });
      this.#left.add(id);
    }
    return open.length;
  }

  ratio(provider: string, model: string): number | null {
    const key = `${provider} ${model}`;
    const known = this.#ratios.get(key);
    if (known !== undefined) return known;
    const found = this.#e.store.readTx((r) => ratioOf(r, provider, model));
    this.#ratios.set(key, found);
    return found;
  }

  report(deviceId?: string, asked: UsageQuery = {}): UsageReport {
    return this.#e.store.readTx((r) =>
      usageReport(r, attendedTime(r, this.#e.clock.now()), { deviceId, asked }),
    );
  }

  #warn(t: Tx, run: Run, quiet: boolean, at: number): void {
    for (const l of this.#limits(t, run, at, quiet)) {
      // The owner is warned of what was spent, not of what a leg may come to spend.
      const now = spent(t, l.money);
      if (l.isPart === true || l.ceiling === 0 || now * 100 < l.ceiling * NOTICE_MARK) continue;
      if (!this.#tell(t, 'budget.warning', { ...l, limit: l.name, spent: now })) continue;
      // One task or one automation may come near its limit every day, and says so where it stops.
      if (l.name === 'run' || l.name === 'automation' || this.#isTold(t, 'budget.reached', l)) continue;
      const when = pastPeriod(l.scope, this.#periods(t, this.#now(t, run)));
      putNotice(t, {
        code: 'budget_warning',
        text: `${LIMIT_WORDS[l.name]}${when} is nearly used up: ${dollars(now)} of ${dollars(l.ceiling)}.`,
      });
    }
  }

  /** The owner is there, so what is known counts, and once for such a day or month they are told of it. */
  #doubted(t: Tx, run: Run, { day, month }: { day: StoredPeriod; month: StoredPeriod }): void {
    const [of, what] = day.unsure === null ? [month, 'this month'] : [day, 'today'];
    if (of.unsure === null) return;
    const told = t
      .prepare(
        "SELECT 1 AS n FROM cards WHERE kind = 'notice' AND created_at >= ? AND json_extract(body, '$.code') = ?",
      )
      .get([of.from, UNSURE]);
    if (told !== undefined) return;
    putNotice(t, {
      ...{ code: UNSURE, threadId: run.threadId, runId: run.id },
      text: `${SINCE[of.unsure]} nobody knows what was spent before it ${what}. Your limits count what is known, and work that goes on without you waits.`,
    });
  }

  #reached(t: Tx, run: Run, no: Refused): void {
    if (no.scope === CLOCK) return noteWrongClock(t, this.#e.clock.now());
    if (no.isPart === true || !this.#tell(t, 'budget.reached', no)) return;
    offerMore(t, run, no);
    const isAckOnly = isOfMandate(no) || no.unsure !== undefined || isUnread(no);
    // A limit is raised with a signature, which no answer to a card brings. So the button leads to where it is signed.
    const actions: NoticeAction[] = isAckOnly ? ['ack'] : ['open', 'ack'];
    putNotice(t, {
      ...{ code: 'budget_reached', threadId: run.threadId, runId: run.id, actions },
      ...(isAckOnly ? {} : { opens: { place: 'editor_at' as const, values: whichLimit(no) } }),
      text:
        whyClosed(no) ??
        `${LIMIT_WORDS[no.limit]} is reached: ${dollars(no.spent)} of ${dollars(no.ceiling)}.`,
    });
  }

  /** Once for each limit and period; a limit that was raised is told of again. False when it had been told. */
  #tell(
    t: Tx,
    type: 'budget.warning' | 'budget.reached',
    l: { limit: string; scope: string; spent: number; ceiling: number; threadId?: string },
  ): boolean {
    if (this.#isTold(t, type, l)) return false;
    t.append({
      ...{ type, payload: { limit: l.limit, scope: l.scope, spent: l.spent, ceiling: l.ceiling } },
      ...(l.threadId === undefined ? {} : { threadId: l.threadId }),
    });
    return true;
  }

  #isTold(
    r: Reader,
    type: 'budget.warning' | 'budget.reached',
    l: { scope: string; ceiling: number },
  ): boolean {
    const row = r
      .prepare(
        `SELECT 1 AS n FROM events WHERE type = '${type}' AND json_extract(payload, '$.scope') = ?
           AND json_extract(payload, '$.ceiling') = ?`,
      )
      .get([l.scope, l.ceiling]);
    return row !== undefined;
  }

  #creditNotice(t: Tx, provider: string): void {
    const c = credit(t, provider);
    if (c === null || c.leftMicro * 100 > c.loadedMicro * CREDIT_MARK) return;
    const scope = `credit:${provider}:${c.lastLoadedAt}`;
    const told = this.#tell(t, 'budget.warning', {
      ...{ limit: 'credit', scope, spent: c.loadedMicro - c.leftMicro, ceiling: c.loadedMicro },
    });
    if (told)
      putNotice(t, {
        code: 'credit_low',
        text: `The credit with ${provider} is at ${dollars(Math.max(0, c.leftMicro))} of ${dollars(c.loadedMicro)}.`,
      });
  }
}

const CREDIT_MARK = 20;
/** What the owner says was paid in advance, less what was used since the first such payment. */
export function credit(
  r: Reader,
  provider: string,
): { loadedMicro: number; leftMicro: number; lastLoadedAt: number } | null {
  const row = r
    .prepare(
      'SELECT sum(loaded_micro) AS n, min(loaded_at) AS first, max(loaded_at) AS last FROM credits WHERE provider = ?',
    )
    .get([provider]);
  if (typeof row?.['n'] !== 'number') return null;
  return {
    ...{ loadedMicro: row['n'], leftMicro: row['n'] - usedSince(r, provider, Number(row['first'])) },
    lastLoadedAt: Number(row['last']),
  };
}

/** A refusal with the limit that made it. */
export type Refused = Refusal & Pick<Limit, 'scope' | 'threadId' | 'unsure' | 'isPart'>;
/** As `POST /limits/raise` names it. The share for work without the owner follows the limit of the month. */
function whichLimit({ limit, scope, ceiling }: Refused): Record<string, string | number> {
  if (limit === 'run') return { limit, run: scope.slice('run:'.length), ceilingMicro: ceiling };
  if (limit === 'unattended_month') return { limit: 'month' };
  // The day stands at the end of the scope.
  return {
    limit: limit === 'automation' || limit === 'bot_day' ? scope.slice(0, scope.lastIndexOf(':')) : limit,
  };
}
/** What a refusal is about when the clock is behind the latest time that was written down. */
export const CLOCK = 'clock';
const UNSURE = 'spend_unsure';
const SINCE: Readonly<Record<Doubt, string>> = {
  restore: 'Since the restore',
  clock: 'Since the clock of this Mac was wrong',
};
const isUnread = (no: Refused): boolean => no.scope.startsWith(UNREAD);
const isOfMandate = (no: Refused): boolean => no.limit === 'mandate_day' || no.limit === 'mandate_month';
/** The owner has never set this limit, and nothing that costs money goes out before they do. */
export const isUnset = (no: Refused): boolean => no.ceiling === 0 && no.scope === no.limit;
/** More of a mandate is a sheet to sign, which comes with the refusal (rule 28). There is one at a time. */
export function offerMore(t: Tx, run: Run, no: Refused): void {
  if (!isOfMandate(no) || run.mandate === undefined || no.unsure !== undefined) return;
  for (const fn of limitHooks()) fn(t, run.mandate, no.limit);
}
/** Why a limit lets nothing through for another reason than its amount; null when it is only used up. */
export function whyClosed(no: Refused): string | null {
  if (no.scope === CLOCK)
    return 'The clock of this Mac was wrong, or it is wrong now, so work that goes on without you waits.';
  if (no.scope.startsWith(OVER))
    return 'The mandate of this work does not count any more, so the work has stopped.';
  if (isUnset(no))
    return 'Set a daily and a monthly spending limit first. Until then nothing that costs money is done.';
  if (isUnread(no))
    return 'Xinu Host is not answering, so nobody can check your spending limits. Work goes on when it answers.';
  if (no.unsure !== undefined)
    return `${SINCE[no.unsure]} nobody knows what was spent, so work that goes on without you waits${no.unsure === 'clock' ? ' until tomorrow' : ''}.`;
  return no.mark === undefined
    ? null
    : `${LIMIT_WORDS[no.limit]} stands at ${no.mark} percent, where work of this priority stops.`;
}
/**
 * The reason that a run gives while it waits for more: `budget` when something is left and too little for what comes next,
 * `budget_spent` when nothing is, and `budget_closed` when the limit lets nothing through whatever is left.
 */
export function waitReason(no: Refused): 'budget' | 'budget_spent' | 'budget_closed' {
  if (whyClosed(no) !== null) return 'budget_closed';
  return no.spent >= no.ceiling ? 'budget_spent' : 'budget';
}
const isQuiet = (stepId: string): boolean => stepId.startsWith(QUIET);
const isAmount = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;
/** What a refusal is about when the mandate itself no longer holds. */
const OVER = 'mandate_over';
/** " of January" or " of January 14" for a scope of another month or day than the present one; else nothing. */
function pastPeriod(scope: string, now: { day: Period; month: Period }): string {
  const name = scope.slice(scope.lastIndexOf(':') + 1);
  if (name === now.day.name || name === now.month.name) return '';
  const isDay = name.length > now.month.name.length;
  const date = new Date(`${isDay ? name : `${name}-01`}T00:00:00Z`);
  const words = date.toLocaleDateString('en-US', {
    ...{ timeZone: 'UTC', month: 'long' as const },
    ...(isDay ? { day: 'numeric' as const } : {}),
  });
  return ` of ${words}`;
}
const isUnattended = (l: LimitName): boolean => l === 'unattended_day' || l === 'unattended_month';
export const dollars = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;
export const LIMIT_WORDS: Readonly<Record<LimitName, string>> = {
  run: 'The spending limit of this task',
  automation: 'The daily limit of this automation',
  mandate_day: 'The daily balance of this mandate',
  mandate_month: 'The monthly balance of this mandate',
  bot_day: 'The daily limit of this bot',
  day: 'The daily spending limit',
  month: 'The monthly spending limit',
  unattended_day: 'The daily limit for work without you',
  unattended_month: 'The monthly share for work without you',
};
