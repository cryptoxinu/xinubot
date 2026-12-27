import type { Tx } from '../store/index.ts';
import { type Cost, PROVIDER } from './types.ts';
import type { Period } from './zone.ts';

type Reader = Pick<Tx, 'prepare'>;

/** Which money: of whom, and in which time. A held reservation counts at the time of its request. */
export interface Scope {
  /** Beside `u`, the usage or the reservation, stands `r`, its run, and `a`, the root of that run. */
  where: string;
  params: readonly (string | number)[];
  period?: Period;
  /** Then `o` stands there too: the run that began all of it, across every step of handing on. */
  byOrigin?: true;
}

export const ALL: Scope = { where: '1', params: [] };
/** How the step ids of quiet work begin (`Budget.quiet`). */
export const QUIET = 'quiet:';
export const UNATTENDED: Scope = {
  where: `(r.attended = 0 OR u.step_id GLOB '${QUIET}*')`,
  params: [],
};
export const ofBot = (bot: string): Scope => ({ where: 'r.bot = ?', params: [bot] });
/** With what it handed on to other bots, through every step and whenever that spends it (R-597). */
export const ofAutomation = (bot: string, slug: string): Scope => ({
  where: `u.step_id NOT GLOB '${QUIET}*' AND o.bot = ? AND o.automation = ?`,
  params: [bot, slug],
  byOrigin: true,
});
/** What work bound to this mandate spends, by whichever run of it. */
export const ofMandate = (id: string): Scope => ({
  where: `u.step_id NOT GLOB '${QUIET}*' AND r.mandate = ?`,
  params: [id],
});
/** Without the threads that are private to another device. */
export const shownTo = (deviceId: string): Scope => ({
  where: 'r.thread_id IN (SELECT id FROM threads WHERE private_to IS NULL OR private_to = ?)',
  params: [deviceId],
});
/** A run with everything below it, without the work that was handed on: that has a root and a limit of its own. */
export const ofTree = (runId: string): Scope => ({
  where: `u.step_id NOT GLOB '${QUIET}*' AND r.id IN (WITH RECURSIVE below (id) AS (
      VALUES (?) UNION SELECT runs.id FROM runs JOIN below ON runs.parent_id = below.id
      WHERE runs.root_id = (SELECT root_id FROM runs WHERE id = ?)) SELECT id FROM below)`,
  params: [runId, runId],
});

const FROM = 'JOIN runs r ON r.id = u.run_id JOIN runs a ON a.id = r.root_id';
/**
 * `o`: the run that began the work of `a`, across every step of handing on. The same way up as `beganAll`. The order of the
 * tables is fixed: turned round, it would go through every run of an automation for each request.
 */
export const ORIGIN = `CROSS JOIN runs o ON o.id = (WITH RECURSIVE up (id, parent) AS (
    SELECT a.id, CASE WHEN a.link = 'handoff' THEN a.parent_id END
    UNION SELECT w.id, CASE WHEN w.link = 'handoff' THEN w.parent_id END
    FROM up JOIN runs p ON p.id = up.parent JOIN runs w ON w.id = p.root_id)
  SELECT id FROM up WHERE parent IS NULL)`;
const from = (s: Scope): string => (s.byOrigin === true ? `${FROM} ${ORIGIN}` : FROM);
const during = (p?: Period): string => (p === undefined ? '' : ' AND u.created_at >= ? AND u.created_at < ?');
const times = (p?: Period): number[] => (p === undefined ? [] : [p.from, p.to]);

/** Whether some of a sum was reckoned here, since the provider did not say what it cost. */
const RECKONED = 'ifnull(max(u.estimated = 1 AND u.cost_micro > 0), 0) AS estimated';
/** What a row says of its cost. */
export const costOf = (row: Record<string, unknown> | undefined): Cost => ({
  costMicro: Number(row?.['cost'] ?? 0),
  ...(Number(row?.['estimated'] ?? 0) === 1 ? { estimated: true } : {}),
});

export const settled = (r: Reader, s: Scope): number => settledCost(r, s).costMicro;
export function settledCost(r: Reader, s: Scope): Cost {
  const row = r
    .prepare(
      `SELECT ifnull(sum(u.cost_micro), 0) AS cost, ${RECKONED} FROM usage u ${from(s)}
       WHERE ${s.where}${during(s.period)}`,
    )
    .get([...s.params, ...times(s.period)]);
  return costOf(row);
}
export function held(r: Reader, s: Scope): number {
  const row = r
    .prepare(
      `SELECT ifnull(sum(u.amount_micro), 0) AS n FROM reservations u ${from(s)}
       WHERE u.state = 'held' AND ${s.where}${during(s.period)}`,
    )
    .get([...s.params, ...times(s.period)]);
  return Number(row?.['n']);
}
export const spent = (r: Reader, s: Scope): number => settled(r, s) + held(r, s);

/**
 * What the requests of this leg have taken since then, with those of all runs below it. A request that went out before
 * counts where it began, whenever its bill comes.
 */
export function takenBy(
  r: Reader,
  { runId, leg, from: since }: { runId: string; leg: number; from: number },
): { settled: number; held: number } {
  const tree = ofTree(runId);
  const row = r
    .prepare(
      `SELECT ifnull(sum(c.cost_micro), 0) AS settled,
         ifnull(sum(CASE WHEN u.state = 'held' THEN u.amount_micro END), 0) AS held
       FROM reservations u ${FROM} LEFT JOIN usage c ON c.reservation_id = u.id
       WHERE ${tree.where} AND u.leg = ? AND u.created_at >= ?`,
    )
    .get([...tree.params, leg, since]);
  return { settled: Number(row?.['settled']), held: Number(row?.['held']) };
}

/**
 * Whose legs keep money (`r` is the run). One that is over keeps nothing, and neither does one that waits for money, else
 * two of them could wait for each other, nor one whose computer the owner has, as nobody knows for how long.
 */
export const KEEPS = `(r.state = 'running' OR (r.state = 'needs_owner' AND r.needs <> 'owner_takeover'
  AND NOT (r.needs = 'limit' AND r.wait_ref IS NOT '${PROVIDER}')))`;
/**
 * What the legs under way have reserved and not spent yet, each under the day and the month for which it did. `but`: those
 * runs do not count, for what a run keeps is there for itself and all below it.
 */
export function kept(r: Reader, s: Scope, but: readonly string[] = []): number {
  return r
    .prepare(
      `SELECT u.run_id AS id, u.leg AS leg, u.reserved_micro AS most, u.created_at AS since
       FROM (SELECT run_id, leg, reserved_micro, reserved_from AS created_at, '' AS step_id FROM run_legs
         WHERE ended_at IS NULL AND leg > 1 AND reserved_micro IS NOT NULL) u ${from(s)}
       WHERE ${KEEPS} AND ${s.where}${during(s.period)}`,
    )
    .all([...s.params, ...times(s.period)])
    .filter((x) => !but.includes(String(x['id'])))
    .reduce((n, x) => {
      const of = { runId: String(x['id']), leg: Number(x['leg']), from: Number(x['since']) };
      const taken = takenBy(r, of);
      return n + Math.max(0, Number(x['most']) - taken.settled - taken.held);
    }, 0);
}

export interface Stretch {
  kind: 'usage' | 'held';
  attended: 'yes' | 'no' | 'unknown';
  mandate: string | null;
  costMicro: number;
}
/** What was settled, or is held, by who was there and by mandate. A settled row keeps both as they were. */
export function stretch(r: Reader, kind: Stretch['kind'], s: Scope): Stretch[] {
  const sql =
    kind === 'usage'
      ? `SELECT u.attended AS attended, u.mandate AS mandate, sum(u.cost_micro) AS cost FROM usage u ${from(s)}
         WHERE ${s.where}${during(s.period)} GROUP BY 1, 2`
      : `SELECT iif(r.attended = 1 AND u.step_id NOT GLOB '${QUIET}*', 'yes', 'no') AS attended,
           iif(u.step_id GLOB '${QUIET}*', NULL, r.mandate) AS mandate, sum(u.amount_micro) AS cost
         FROM reservations u ${from(s)} WHERE u.state = 'held' AND ${s.where}${during(s.period)} GROUP BY 1, 2`;
  return r
    .prepare(sql)
    .all([...s.params, ...times(s.period)])
    .map((x) => ({
      ...{ kind, attended: String(x['attended']) as Stretch['attended'], costMicro: Number(x['cost']) },
      mandate: x['mandate'] === null ? null : String(x['mandate']),
    }));
}

/** Requests that were refused before any answer: how many, and what they would have cost. */
export function assumedFree(r: Reader, s: Scope): { count: number; wouldCostMicro: number } {
  const row = r
    .prepare(
      `SELECT count(*) AS n, ifnull(sum(u.assumed_free_micro), 0) AS cost FROM usage u ${from(s)}
       WHERE u.assumed_free_micro IS NOT NULL AND ${s.where}${during(s.period)}`,
    )
    .get([...s.params, ...times(s.period)]);
  return { count: Number(row?.['n']), wouldCostMicro: Number(row?.['cost']) };
}

/** Settled cost by the value of an expression, dearest first. */
export function costBy(r: Reader, columns: string, s: Scope): Record<string, string | number>[] {
  return r
    .prepare(
      `SELECT ${columns}, sum(u.cost_micro) AS cost, ${RECKONED} FROM usage u ${from(s)}
       WHERE ${s.where}${during(s.period)} GROUP BY ${columns.replaceAll(/ AS \w+/g, '')} ORDER BY cost DESC`,
    )
    .all([...s.params, ...times(s.period)]) as Record<string, string | number>[];
}

/** How many requests, tokens and what cost, by the value of an expression; its key is null where that has none. */
export function countBy(
  r: Reader,
  column: string,
  s: Scope,
): { key: string | null; requests: number; tokens: number; costMicro: number }[] {
  return r
    .prepare(
      `SELECT ${column} AS key, count(*) AS requests, sum(u.cost_micro) AS cost,
         sum(u.input + u.cached_read + u.cache_write + u.output) AS tokens
       FROM usage u ${from(s)} WHERE ${s.where}${during(s.period)} GROUP BY ${column} ORDER BY cost DESC, key`,
    )
    .all([...s.params, ...times(s.period)])
    .map((x) => ({
      key: x['key'] === null ? null : String(x['key']),
      ...{ requests: Number(x['requests']), tokens: Number(x['tokens']), costMicro: Number(x['cost']) },
    }));
}
