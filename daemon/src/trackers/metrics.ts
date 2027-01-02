import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { FIGURES } from '../voices/claims.ts';
import { isApproved, keepsDrafts } from './drafts.ts';
import { type Collection, type Values, textOf } from './types.ts';
import { isDay } from './values.ts';

/** An open correction concerns exactly the revision the owner saw. Rejecting it or editing the row retires it.
 * Compare the message's day with the figure's day, never the time at which a bot happened to read old mail. */
export function staleFigures(r: Reader, space: string): Set<string> {
  const pending = r
    .prepare(
      `SELECT rec.id, rec.data ->> 'as_of' AS as_of, max(e.value ->> 'observedAt') AS at
       FROM proposals p, json_each(p.change, '$.asks') a, json_each(a.value, '$.evidence') e
       JOIN records rec ON rec.id = a.value ->> 'recordId'
      WHERE p.kind = 'tracker_field' AND p.state = 'open' AND p.target = ?
        AND rec.space = ? AND rec.collection = ? AND rec.deleted_at IS NULL
        AND rec.rev = p.change ->> 'metricRev' AND rec.data ->> 'status' = 'approved'
        AND a.value ->> 'field' IN ('value', 'unit') AND e.value ->> 'kind' = 'mail'
      GROUP BY rec.id`,
    )
    .all([`${space}/${FIGURES}`, space, FIGURES]);
  const stale = new Set<string>();
  if (pending.length === 0) return stale;
  const zone = ownerZone(r);
  for (const row of pending)
    if (dayOf(Number(row['at']), zone).name > String(row['as_of'])) stale.add(String(row['id']));
  return stale;
}

/** The same gate for a quoted line, an answer filled in by code and the claims of a draft. */
export function usableFigure(c: Collection, data: Values): boolean {
  return (
    keepsDrafts(c) &&
    isApproved(data) &&
    isDay(textOf(data['as_of'])) &&
    textOf(data['metric']).trim() !== '' &&
    typeof data['value'] === 'number'
  );
}
