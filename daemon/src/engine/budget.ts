import type { NoticeAction } from '@xinu/proto';
import { randomUUID } from 'node:crypto';
import { XinuError } from '../errors.ts';
import { isSilent } from '../policy/host-view.ts';
import { ceilingOf, findItem } from '../policy/signed-items.ts';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { fault } from './fault.ts';
import { putNotice } from './health.ts';
import { isBelow, isNews } from './links.ts';
import { findRun, isActive, readRun } from './rows.ts';
import { pushInput, storedInputs, writeInputs } from './run-states.ts';
import type { Budget, LimitName, NewUsage, Refusal, Reservation, Run, UsageReport } from './types.ts';
import { ALL, QUIET, type Scope, UNATTENDED, ofAutomation, ofBot, ofTree, settled, spent } from './usage.ts';
import { usageReport } from './report.ts';
import { ratioOf, usedSince } from './usage-months.ts';
import { type Period, dayOf, monthOf, ownerZone } from './zone.ts';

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
  /** Of a limit of one run: what is told of it stays with those who may see that thread (R-127). */
  threadId?: string;
  /** What a run below another one was given: that one hears of its end, and the owner is not asked to raise it. */
  isPart?: boolean;
}

/** What this run may spend: what it was given, or what the owner has raised that to. */
export const runLimit = (r: Reader, run: Run): number =>
  Math.max(run.budgetMicro, ceilingOf(r, `run:${run.id}`) ?? 0);
const above = (r: Reader, run: Run): Run | null =>
  run.id === run.rootId || run.parentId === undefined ? null : findRun(r, run.parentId);

/** The limits of the whole system, as far as the owner has set them. */
export function systemLimits(r: Reader, day: Period, month: Period): Limit[] {
  const monthly = ceilingOf(r, 'month');
  const of = (name: LimitName, period: Period, money: Scope, ceiling: number | null): Limit[] =>
    ceiling === null ? [] : [{ name, scope: `${name}:${period.name}`, money: { ...money, period }, ceiling }];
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

  #periods(r: Reader, at: number): { day: Period; month: Period } {
    const zone = ownerZone(r);
    return { day: dayOf(at, zone), month: monthOf(at, zone) };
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
    const root = readRun(r, run.rootId);
    if (root.automation !== undefined && !quiet) {
      const name = `${root.bot}/${root.automation}`;
      const ceiling = ceilingOf(r, `automation:${name}`);
      const money = { ...ofAutomation(root.bot, root.automation), period: day };
      if (ceiling !== null)
        found.push({ name: 'automation', scope: `automation:${name}:${day.name}`, money, ceiling });
    }
    const bots = ceilingOf(r, `bot_day:${run.bot}`);
    if (bots !== null)
      found.push({
        ...{ name: 'bot_day', scope: `bot_day:${run.bot}:${day.name}`, ceiling: bots },
        money: { ...ofBot(run.bot), period: day },
      });
    return [
      ...found,
      ...systemLimits(r, day, month).filter((l) => quiet || !run.attended || !isUnattended(l.name)),
    ];
  }

  /** The share of a limit at which this run stops, by the priority of its automation. */
  #mark(r: Reader, run: Run): 80 | 90 | 100 {
    const root = readRun(r, run.rootId);
    if (root.automation === undefined) return 100;
    const row = r
      .prepare('SELECT priority FROM automations WHERE bot = ? AND slug = ?')
      .get([root.bot, root.automation]);
    const priority = row === undefined ? 'normal' : row['priority'];
    return priority === 'low' || priority === 'normal' ? PRIORITY_MARK[priority] : 100;
  }

  /** Why a request of this size may not go out at that time; null when it may. */
  #refusal(r: Reader, run: Run, amount: number, at: number, quiet = false): Refused | null {
    if (amount === 0) return null;
    // Until the owner has set both, nothing that costs money goes out.
    for (const name of ['day', 'month'] as const) {
      if (ceilingOf(r, name) !== null) continue;
      // It is set, and nobody can say whether it is the newest. Each day the owner hears of that once.
      const isUnread = isSilent(r) && findItem(r, 'limit', name) !== null;
      const scope = isUnread ? `${UNREAD}${this.#periods(r, at).day.name}` : name;
      return { ok: false, limit: name, scope, spent: 0, ceiling: 0 };
    }
    const mark = quiet ? 100 : this.#mark(r, run);
    for (const l of this.#limits(r, run, at, quiet)) {
      const now = spent(r, l.money);
      const refused = {
        ...{ ok: false as const, limit: l.name, scope: l.scope, spent: now, ceiling: l.ceiling },
        ...(l.threadId === undefined ? {} : { threadId: l.threadId }),
        ...(l.isPart === undefined ? {} : { isPart: true }),
      };
      const most = quiet && !isUnattended(l.name) ? l.ceiling * (1 - LEFT_BY_QUIET) : l.ceiling;
      if (now + amount > most) return refused;
      if (mark !== 100 && now * 100 >= l.ceiling * mark) return { ...refused, mark };
    }
    return null;
  }

  hasRoom(r: Reader, runId: string, amount: number): boolean {
    return this.#refusal(r, readRun(r, runId), amount, this.#e.clock.now()) === null;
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
      report: (deviceId) => this.report(deviceId),
      quiet: () => this.quiet(),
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

  #reserve(q: Reservation, check: (t: Tx) => void): { ok: true; id: string } | Refusal {
    FAULT: fault('before_reserve_commit');
    const answer = this.#e.store.tx((t) => {
      check(t);
      return this.reserveIn(t, q);
    });
    FAULT: fault('after_reserve_commit');
    return answer;
  }

  /**
   * In the caller's transaction. A refusal writes its notice and is no error. It has one moment, so that it is checked,
   * named and counted in the same day also when midnight passes meanwhile.
   */
  reserveIn(t: Tx, q: Reservation): { ok: true; id: string } | Refusal {
    if (!isAmount(q.amountMicro) || !Number.isInteger(q.priceVersion))
      throw new XinuError('price_unknown', 'a request without a price is not made');
    const run = readRun(t, q.runId);
    const now = this.#e.clock.now();
    const quiet = isQuiet(q.stepId);
    const no = this.#refusal(t, run, q.amountMicro, now, quiet);
    if (no !== null) {
      this.#reached(t, run, no);
      if (run.attended && !quiet) {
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
    const id = `rsv_${randomUUID()}`;
    t.prepare(
      `INSERT INTO reservations (id, run_id, step_id, attempt, limits, amount_micro, price_version, provider, model,
         profile, request_bytes, state, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?)`,
    ).run([
      ...[
        id,
        q.runId,
        q.stepId,
        q.attempt,
        JSON.stringify(this.#limits(t, run, now, quiet).map((l) => l.scope)),
      ],
      ...[q.amountMicro, q.priceVersion, q.provider ?? null, q.model ?? null, q.profile ?? null],
      ...[q.requestBytes ?? null, now],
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
    if (usage === null) return;
    const run = readRun(t, String(row['run_id']));
    t.prepare(
      `INSERT INTO usage (id, run_id, step_id, attempt, reservation_id, bot, space, source, automation, provider, model,
         profile, input, cached_read, cache_write, output, units, request_bytes, cost_micro, estimated,
         assumed_free_micro, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    ]);
    const quiet = isQuiet(String(row['step_id']));
    if (!quiet)
      t.prepare('UPDATE runs SET spent_micro = spent_micro + ? WHERE id = ?').run([usage.costMicro, run.id]);
    this.#ratios.delete(`${usage.provider} ${usage.model}`);
    this.#recorded(t, run, usage.costMicro);
    this.#warn(t, run, quiet);
    this.#creditNotice(t, usage.provider);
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
  }

  #recorded(t: Tx, run: Run, costMicro: number): void {
    const { day, month } = this.#periods(t, this.#e.clock.now());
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

  report(deviceId?: string): UsageReport {
    return this.#e.store.readTx((r) => usageReport(r, this.#e.clock.now(), deviceId));
  }

  #warn(t: Tx, run: Run, quiet: boolean): void {
    for (const l of this.#limits(t, run, this.#e.clock.now(), quiet)) {
      const now = spent(t, l.money);
      if (l.isPart === true || l.ceiling === 0 || now * 100 < l.ceiling * NOTICE_MARK) continue;
      this.#tell(t, 'budget.warning', { ...l, limit: l.name, spent: now });
    }
  }

  #reached(t: Tx, run: Run, no: Refused): void {
    if (no.isPart === true || !this.#tell(t, 'budget.reached', no)) return;
    const what = WORDS[no.limit];
    // A limit is raised with a signature, which no answer to a card brings. So the button leads to where it is signed.
    const isKnown = !no.scope.startsWith(UNREAD);
    const actions: NoticeAction[] = isKnown ? ['open', 'ack'] : ['ack'];
    putNotice(t, {
      ...{ code: 'budget_reached', threadId: run.threadId, runId: run.id, actions },
      ...(isKnown ? { opens: { place: 'editor_at' as const, values: whichLimit(no) } } : {}),
      text:
        no.ceiling === 0 && no.scope === no.limit
          ? 'Set a daily and a monthly spending limit first. Until then nothing that costs money is done.'
          : no.scope.startsWith(UNREAD)
            ? 'Xinu Host is not answering, so nobody can check your spending limits. Work goes on when it answers.'
            : no.mark === undefined
              ? `${what} is reached: ${dollars(no.spent)} of ${dollars(no.ceiling)}.`
              : `${what} stands at ${no.mark} percent, where work of this priority stops.`,
    });
  }

  /** Once for each limit and period; a limit that was raised is told of again. False when it had been told. */
  #tell(
    t: Tx,
    type: 'budget.warning' | 'budget.reached',
    l: { limit: string; scope: string; spent: number; ceiling: number; threadId?: string },
  ): boolean {
    const told = t
      .prepare(
        `SELECT 1 AS n FROM events WHERE type = '${type}' AND json_extract(payload, '$.scope') = ?
           AND json_extract(payload, '$.ceiling') = ?`,
      )
      .get([l.scope, l.ceiling]);
    if (told !== undefined) return false;
    t.append({
      ...{ type, payload: { limit: l.limit, scope: l.scope, spent: l.spent, ceiling: l.ceiling } },
      ...(l.threadId === undefined ? {} : { threadId: l.threadId }),
    });
    return true;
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

type Refused = Refusal & Pick<Limit, 'scope' | 'threadId' | 'isPart'>;
/** As `POST /limits/raise` names it. The share for work without the owner follows the limit of the month. */
function whichLimit({ limit, scope, ceiling }: Refused): Record<string, string | number> {
  if (limit === 'run') return { limit, run: scope.slice('run:'.length), ceilingMicro: ceiling };
  if (limit === 'unattended_month') return { limit: 'month' };
  // The day stands at the end of the scope.
  return {
    limit: limit === 'automation' || limit === 'bot_day' ? scope.slice(0, scope.lastIndexOf(':')) : limit,
  };
}
const isQuiet = (stepId: string): boolean => stepId.startsWith(QUIET);
const isAmount = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;
const isUnattended = (l: LimitName): boolean => l === 'unattended_day' || l === 'unattended_month';
const dollars = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;
const WORDS: Readonly<Record<LimitName, string>> = {
  run: 'The spending limit of this task',
  automation: 'The daily limit of this automation',
  bot_day: 'The daily limit of this bot',
  day: 'The daily spending limit',
  month: 'The monthly spending limit',
  unattended_day: 'The daily limit for work without you',
  unattended_month: 'The monthly share for work without you',
};
