import type { Tx } from '../store/index.ts';
import type { Period } from './zone.ts';

type Reader = Pick<Tx, 'prepare'>;

/** Which money: of whom, and in which time. A held reservation counts at the time of its request. */
export interface Scope {
  /** Beside `u`, the usage or the reservation, stands `r`, its run, and `a`, the root of that run. */
  where: string;
  params: readonly (string | number)[];
  period?: Period;
}

export const ALL: Scope = { where: '1', params: [] };
/** How the step ids of quiet work begin (`Budget.quiet`). */
export const QUIET = 'quiet:';
export const UNATTENDED: Scope = {
  where: `(r.attended = 0 OR u.step_id GLOB '${QUIET}*')`,
  params: [],
};
export const ofBot = (bot: string): Scope => ({ where: 'r.bot = ?', params: [bot] });
export const ofAutomation = (bot: string, slug: string): Scope => ({
  where: `u.step_id NOT GLOB '${QUIET}*' AND a.bot = ? AND a.automation = ?`,
  params: [bot, slug],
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
/** A run with everything below it. */
export const ofTree = (runId: string): Scope => ({
  where: `u.step_id NOT GLOB '${QUIET}*' AND r.id IN (WITH RECURSIVE below (id) AS (
      VALUES (?) UNION SELECT runs.id FROM runs JOIN below ON runs.parent_id = below.id) SELECT id FROM below)`,
  params: [runId],
});

const FROM = 'JOIN runs r ON r.id = u.run_id JOIN runs a ON a.id = r.root_id';
const during = (p?: Period): string => (p === undefined ? '' : ' AND u.created_at >= ? AND u.created_at < ?');
const times = (p?: Period): number[] => (p === undefined ? [] : [p.from, p.to]);

export function settled(r: Reader, s: Scope): number {
  const row = r
    .prepare(
      `SELECT ifnull(sum(u.cost_micro), 0) AS n FROM usage u ${FROM} WHERE ${s.where}${during(s.period)}`,
    )
    .get([...s.params, ...times(s.period)]);
  return Number(row?.['n']);
}
export function held(r: Reader, s: Scope): number {
  const row = r
    .prepare(
      `SELECT ifnull(sum(u.amount_micro), 0) AS n FROM reservations u ${FROM}
       WHERE u.state = 'held' AND ${s.where}${during(s.period)}`,
    )
    .get([...s.params, ...times(s.period)]);
  return Number(row?.['n']);
}
export const spent = (r: Reader, s: Scope): number => settled(r, s) + held(r, s);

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
      ? `SELECT u.attended AS attended, u.mandate AS mandate, sum(u.cost_micro) AS cost FROM usage u ${FROM}
         WHERE ${s.where}${during(s.period)} GROUP BY 1, 2`
      : `SELECT iif(r.attended = 1 AND u.step_id NOT GLOB '${QUIET}*', 'yes', 'no') AS attended,
           iif(u.step_id GLOB '${QUIET}*', NULL, r.mandate) AS mandate, sum(u.amount_micro) AS cost
         FROM reservations u ${FROM} WHERE u.state = 'held' AND ${s.where}${during(s.period)} GROUP BY 1, 2`;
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
      `SELECT count(*) AS n, ifnull(sum(u.assumed_free_micro), 0) AS cost FROM usage u ${FROM}
       WHERE u.assumed_free_micro IS NOT NULL AND ${s.where}${during(s.period)}`,
    )
    .get([...s.params, ...times(s.period)]);
  return { count: Number(row?.['n']), wouldCostMicro: Number(row?.['cost']) };
}

/** Settled cost by the value of an expression, dearest first. */
export function costBy(r: Reader, columns: string, s: Scope): Record<string, string | number>[] {
  return r
    .prepare(
      `SELECT ${columns}, sum(u.cost_micro) AS cost FROM usage u ${FROM}
       WHERE ${s.where}${during(s.period)} GROUP BY ${columns.replaceAll(/ AS \w+/g, '')} ORDER BY cost DESC`,
    )
    .all([...s.params, ...times(s.period)]) as Record<string, string | number>[];
}

/** The highest number of input tokens for each byte of a request, over the requests whose tokens were counted. */
export function ratioOf(r: Reader, provider: string, model: string): number | null {
  const row = r
    .prepare(
      `SELECT max(CAST(input + cached_read + cache_write AS REAL) / request_bytes) AS n FROM usage
       WHERE provider = ? AND model = ? AND request_bytes > 0
         AND input + cached_read + cache_write > 0`,
    )
    .get([provider, model]);
  return typeof row?.['n'] === 'number' ? row['n'] : null;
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
       FROM usage u ${FROM} WHERE ${s.where}${during(s.period)} GROUP BY ${column} ORDER BY cost DESC, key`,
    )
    .all([...s.params, ...times(s.period)])
    .map((x) => ({
      key: x['key'] === null ? null : String(x['key']),
      ...{ requests: Number(x['requests']), tokens: Number(x['tokens']), costMicro: Number(x['cost']) },
    }));
}
