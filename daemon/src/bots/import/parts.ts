import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import type { ReportItem } from './types.ts';

/*
 * What an import says while it is read, a row for each of its writes (`import_parts`). Its report is written once, at the
 * end, and takes their place.
 */

/** What one write adds. */
interface Part {
  items: readonly ReportItem[];
  /** Files of which more follows. */
  open: readonly string[];
  /** Files of which nothing follows any more. */
  closed: readonly string[];
}

export function putPart(t: Tx, id: string, { items, open, closed }: Part, now: number): void {
  const report = {
    items,
    ...(open.length === 0 ? {} : { open }),
    ...(closed.length === 0 ? {} : { closed }),
  };
  t.prepare('INSERT INTO import_parts (import_id, report, created_at) VALUES (?, ?, ?)').run([
    ...[id, JSON.stringify(report), now],
  ]);
}
export const dropParts = (t: Tx, id: string): void =>
  void t.prepare('DELETE FROM import_parts WHERE import_id = ?').run([id]);

/** What an import has said while it was read, and the files that it was in the middle of. */
export function savedOf(r: Reader, id: string): { items: ReportItem[]; inside: string[] } {
  const items: ReportItem[] = [];
  const inside = new Set<string>();
  for (const row of r.prepare('SELECT report FROM import_parts WHERE import_id = ? ORDER BY n').all([id])) {
    const part = JSON.parse(String(row['report'])) as Partial<Part>;
    items.push(...(part.items ?? []));
    for (const source of part.open ?? []) inside.add(source);
    for (const source of part.closed ?? []) inside.delete(source);
  }
  return { items, inside: [...inside] };
}

/** The report of one that was ended from outside, and whose own was never written: with what it had said until then. */
export function withParts(r: Reader, id: string, report: JsonObject): JsonObject {
  const { items } = savedOf(r, id);
  return items.length === 0 ? report : { ...report, items: items as unknown as JsonObject[] };
}
