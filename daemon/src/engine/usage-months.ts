import type { Row, Tx } from '../store/index.ts';
import type { Stretch } from './usage.ts';
import { type Period, monthOf } from './zone.ts';

type Reader = Pick<Tx, 'prepare'>;

/** The name of one row, as the table has it, and what is added up in it. */
const KEY = [
  ...['month', 'from_at', 'bot', 'space', 'source', 'automation', 'provider', 'model', 'profile'],
  ...['private_to', 'mandate', 'attended'],
] as const;
const SUMS = [
  ...['requests', 'input', 'cached_read', 'cache_write', 'output', 'cost_micro', 'estimated'],
  ...['assumed_free', 'assumed_free_micro'],
] as const;
const MOST = ['most_tokens_a_byte', 'most_overrun', 'dearest_search_micro'] as const;

const SEARCHES = "(json_extract(units, '$.x_post') > 0 OR json_extract(units, '$.search_call') > 0)";
const ADD = `INSERT INTO usage_months (${[...KEY, ...SUMS, ...MOST].join(', ')}, created_at)
  VALUES (${[...KEY, ...SUMS, ...MOST].map((c) => `:${c}`).join(', ')}, :now)
  ON CONFLICT (${KEY.join(', ')}) DO UPDATE SET
    ${SUMS.map((c) => `${c} = ${c} + excluded.${c}`).join(', ')},
    ${MOST.map((c) => `${c} = nullif(max(ifnull(${c}, -1e99), ifnull(excluded.${c}, -1e99)), -1e99)`).join(', ')}`;

/**
 * Puts the usage of a run into the totals of its months and deletes it, with its reservations, in one transaction of the
 * caller's. Only what was asked before `before` goes, so that whoever counts days and months finds the rows of the time
 * that they count. False: something is left.
 */
export function foldUsage(t: Tx, runId: string, o: { before: number; zone: string; now: number }): boolean {
  const rows = t
    .prepare(
      `SELECT u.*, v.amount_micro, t.private_to, ${SEARCHES} AS is_search,
         ifnull((SELECT max(c.loaded_at) FROM credits c WHERE c.provider = u.provider AND c.loaded_at <= u.created_at),
           0) AS loaded_at
       FROM usage u JOIN runs r ON r.id = u.run_id JOIN threads t ON t.id = r.thread_id
         LEFT JOIN reservations v ON v.id = u.reservation_id
       WHERE u.run_id = ? AND u.created_at < ?`,
    )
    .all([runId, o.before]);
  const add = t.prepare(ADD);
  let month: Period | null = null;
  for (const u of rows) {
    const at = Number(u['created_at']);
    if (month === null || at < month.from || at >= month.to) month = monthOf(at, o.zone);
    add.run({
      ...{ month: month.name, from_at: Math.max(month.from, Number(u['loaded_at'])), now: o.now },
      ...Object.fromEntries(KEY.slice(2).map((c) => [c, u[c] ?? ''])),
      ...{ requests: 1, ...Object.fromEntries(SUMS.slice(1, 7).map((c) => [c, u[c] ?? 0])) },
      assumed_free: u['assumed_free_micro'] === null ? 0 : 1,
      assumed_free_micro: u['assumed_free_micro'] ?? 0,
      ...greatest(u),
    });
  }
  t.prepare('DELETE FROM usage WHERE run_id = ? AND created_at < ?').run([runId, o.before]);
  t.prepare(
    `DELETE FROM reservations WHERE run_id = ?1 AND state <> 'held'
       AND NOT EXISTS (SELECT 1 FROM usage u WHERE u.run_id = ?1 AND u.reservation_id = reservations.id)`,
  ).run([runId]);
  return (
    t
      .prepare(
        `SELECT 1 AS n FROM usage WHERE run_id = ?1
         UNION ALL SELECT 1 FROM reservations WHERE run_id = ?1 LIMIT 1`,
      )
      .get([runId]) === undefined
  );
}

/** What the next request of this kind is reserved by. An estimate says nothing of what a request costs. */
function greatest(u: Row): Record<(typeof MOST)[number], number | null> {
  const tokens = Number(u['input']) + Number(u['cached_read']) + Number(u['cache_write']);
  const [bytes, amount, cost] = [
    Number(u['request_bytes']),
    Number(u['amount_micro'] ?? 0),
    Number(u['cost_micro']),
  ];
  const counted = u['estimated'] === 0;
  return {
    most_tokens_a_byte: bytes > 0 && tokens > 0 ? tokens / bytes : null,
    most_overrun: counted && amount > 0 ? (cost - amount) / amount : null,
    dearest_search_micro: counted && u['is_search'] === 1 ? cost : null,
  };
}

const numberIn = (r: Reader, sql: string, params: (string | number | null)[]): number | null => {
  const n = r.prepare(sql).get(params)?.['n'];
  return typeof n === 'number' ? n : null;
};

/** What was used of this provider since a payment in advance, the months without detail among it. */
export const usedSince = (
  r: Reader,
  provider: string,
  since: number,
  profile: string | null = null,
): number =>
  numberIn(
    r,
    `SELECT (SELECT ifnull(sum(cost_micro), 0) FROM usage
         WHERE provider = ?1 AND created_at >= ?2 AND (?3 IS NULL OR profile = ?3))
       + (SELECT ifnull(sum(cost_micro), 0) FROM usage_months
         WHERE provider = ?1 AND from_at >= ?2 AND (?3 IS NULL OR profile = ?3)) AS n`,
    [provider, since, profile],
  ) ?? 0;

/**
 * What of a stretch has no detail any more, by who was there and by mandate. Nobody knows its days, so a month is a part
 * of the stretch in which it begins.
 */
export const foldedStretch = (r: Reader, period: Period, deviceId?: string): Stretch[] =>
  r
    .prepare(
      `SELECT attended, mandate, sum(cost_micro) AS cost FROM usage_months
       WHERE from_at >= ?1 AND from_at < ?2 AND (?3 IS NULL OR private_to IN ('', ?3)) GROUP BY 1, 2`,
    )
    .all([period.from, period.to, deviceId ?? null])
    .map((x) => ({
      ...{
        kind: 'usage',
        attended: String(x['attended']) as Stretch['attended'],
        costMicro: Number(x['cost']),
      },
      mandate: x['mandate'] === '' ? null : String(x['mandate']),
    }));

/** The highest number of input tokens for each byte of a request, over the requests whose tokens were counted. */
export const ratioOf = (r: Reader, provider: string, model: string): number | null =>
  numberIn(
    r,
    `SELECT max(n) AS n FROM (
       SELECT max(CAST(input + cached_read + cache_write AS REAL) / request_bytes) AS n FROM usage
         WHERE provider = ?1 AND model = ?2 AND request_bytes > 0 AND input + cached_read + cache_write > 0
       UNION ALL SELECT max(most_tokens_a_byte) FROM usage_months WHERE provider = ?1 AND model = ?2)`,
    [provider, model],
  );

/** The largest share by which a request has passed what was reserved for it. */
export const overrunOf = (r: Reader): number =>
  numberIn(
    r,
    `SELECT max(n) AS n FROM (
       SELECT max(CAST(u.cost_micro - v.amount_micro AS REAL) / v.amount_micro) AS n
         FROM usage u JOIN reservations v ON v.id = u.reservation_id WHERE u.estimated = 0 AND v.amount_micro > 0
       UNION ALL SELECT max(most_overrun) FROM usage_months)`,
    [],
  ) ?? 0;

/** What the dearest search with this provider has cost. */
export const dearestSearch = (r: Reader, provider: string): number =>
  numberIn(
    r,
    `SELECT max(n) AS n FROM (
       SELECT max(cost_micro) AS n FROM usage WHERE provider = ?1 AND estimated = 0 AND ${SEARCHES}
       UNION ALL SELECT max(dearest_search_micro) FROM usage_months WHERE provider = ?1)`,
    [provider],
  ) ?? 0;
