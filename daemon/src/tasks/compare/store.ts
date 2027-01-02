import type { Reader } from '../../engine/rows.ts';
import type { BlobStore, Tx } from '../../store/index.ts';
import { threadOfRun } from '../../store/talks.ts';
import type { Offer } from './offer.ts';

const read = (x: Record<string, unknown>): Offer => {
  const json = <K extends string, T>(name: K): { [P in K]?: T } =>
    (typeof x[name] === 'string' ? { [name]: JSON.parse(x[name]) as T } : {}) as { [P in K]?: T };
  const text = (name: string): string | undefined => (typeof x[name] === 'string' ? x[name] : undefined);
  const [link, capture, code] = [text('link'), text('capture'), text('code')];
  return {
    ...{ id: String(x['id']), runId: String(x['run_id']), source: String(x['source']) },
    ...{ account: text('account') ?? null, seenAt: Number(x['seen_at']), kind: String(x['kind']) },
    ...{ fields: JSON.parse(String(x['fields'])) as Offer['fields'], freshUntil: Number(x['fresh_until']) },
    ...json<'total', NonNullable<Offer['total']>>('total'),
    ...json<'cash', NonNullable<Offer['cash']>>('cash'),
    ...(typeof x['points'] === 'number' ? { points: x['points'] } : {}),
    ...(code === undefined ? {} : { code: code as NonNullable<Offer['code']> }),
    ...(link === undefined ? {} : { link }),
    ...(capture === undefined ? {} : { capture }),
  };
};
/** The rows of a run in the order in which they were read. */
export const offersOf = (r: Reader, runId: string): Offer[] =>
  r.prepare('SELECT * FROM task_offers WHERE run_id = ? ORDER BY rowid').all([runId]).map(read);

type Files = Pick<BlobStore, 'addRef' | 'dropNow'>;
export function putOffers(t: Tx, files: Files, all: readonly Offer[], now: number): void {
  const [first] = all;
  const thread = first === undefined ? null : threadOfRun(t, first.runId);
  const put = t.prepare(
    `INSERT INTO task_offers (id, run_id, source, account, seen_at, kind, fields, total, points, cash, code, link,
       capture, fresh_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const o of all) {
    if (o.capture !== undefined) files.addRef(t, o.capture);
    put.run([
      ...[
        o.id,
        o.runId,
        o.source,
        o.account,
        o.seenAt,
        o.kind,
        JSON.stringify(t.cleanJson(o.fields, thread)),
      ],
      ...[o.total === undefined ? null : JSON.stringify(o.total), o.points ?? null],
      ...[o.cash === undefined ? null : JSON.stringify(o.cash), o.code ?? null, o.link ?? null],
      ...[o.capture ?? null, o.freshUntil, now],
    ]);
  }
}
/** With the last row that a page proves, the page goes too, and not only with the next sweep. */
const gone = (t: Tx, files: Files, rows: readonly Record<string, unknown>[]): void => {
  for (const { capture } of rows) if (typeof capture === 'string') files.dropNow(t, capture);
};
/**
 * What is read anew takes the place of what was read there before. `but`: the new rows. They are there first, since the
 * same page can prove them, and it goes with its last row.
 */
export function dropOffers(
  t: Tx,
  files: Files,
  at: { runId: string; source: string; kind?: string; but?: readonly Offer[] },
): void {
  const but = JSON.stringify((at.but ?? []).map((o) => o.id));
  gone(
    t,
    files,
    t
      .prepare(
        `DELETE FROM task_offers WHERE run_id = ?1 AND source = ?2 AND (?3 IS NULL OR kind = ?3)
           AND id NOT IN (SELECT value FROM json_each(?4)) RETURNING capture`,
      )
      .all([at.runId, at.source, at.kind ?? null, but]),
  );
}
const KEPT_MS = 30 * 86_400_000;
/** Rows and the pages that prove them go after thirty days (rule 73). */
export function expireOffers(t: Tx, files: Files, now: number): void {
  gone(
    t,
    files,
    t.prepare('DELETE FROM task_offers WHERE seen_at < ? RETURNING capture').all([now - KEPT_MS]),
  );
}
