import type { Reader } from '../engine/rows.ts';
import type { Collection, Evidence } from './types.ts';

/** The original recipe is still in the files of existing trackers. Respect custom keys. */
export function receiptMails(r: Reader, c: Collection): Map<string, string> | null {
  if (
    c.slug !== 'receipts' ||
    !['shop,date,total', 'shop,date,total,number'].includes(c.schema.key.join(','))
  )
    return null;
  // Only the mail that created a row identifies it. Later edits may cite other sources.
  // Keep removed rows here too so Undo can check whether the same mail has since been imported again.
  const rows = r
    .prepare(
      `SELECT x.id, e.value ->> 'ref' AS ref
     FROM records x JOIN record_history h ON h.record_id = x.id AND h.rev = 1, json_each(h.evidence) e
     WHERE x.space = ? AND x.collection = ? AND e.value ->> 'kind' = 'mail' AND e.value ->> 'field' IS NULL`,
    )
    .all([c.space, c.slug]);
  return new Map(rows.map((row) => [String(row['id']), String(row['ref'])]));
}

export const receiptMail = (evidence: readonly Evidence[]): string | undefined =>
  evidence.find((e) => e.kind === 'mail' && e.field === undefined)?.ref;
