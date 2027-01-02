import type { Json } from '@xinu/proto';
import type { Row, Tx } from '../store/index.ts';
import { isGone } from '../trackers/rows.ts';
import { type Collection, type Values, isEmpty } from '../trackers/types.ts';
import { same } from '../trackers/values.ts';
import { type Line, nameOfKey } from './shape.ts';

const STAND_IN = /\[vault: [^\][\n]{0,400}\]/;
const escaped = (s: string): string => s.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&');

/** What stood in a field, as it is without the value: a text with the stand-in, or nothing at all. */
function fits(left: Json, cell: Json): boolean {
  if (isGone(left)) return true;
  if (typeof left !== 'string' || !STAND_IN.test(left)) return false;
  // The sheet has the stand-in too, so somebody has put it there.
  if (typeof cell === 'string' && STAND_IN.test(cell)) return false;
  const parts = left.split(new RegExp(STAND_IN, 'g')).map(escaped);
  return new RegExp(`^${parts.join('[^]+?')}$`, 'u').test(
    typeof cell === 'string' ? cell : JSON.stringify(cell),
  );
}

/**
 * The first line of a sheet that seems to hold what went out of the tracker for good or into the vault (R-545). Nothing
 * here knows the value. So a cell counts when it says the rest of the same words, or when its field had to be emptied, and
 * the owner decides.
 */
export function stillThere(
  t: Tx,
  c: Collection,
  lines: readonly Line[],
): { line: number; field: string } | null {
  const rows = new Map<string, { data: Values; left: [string, Json][] }>();
  const parsed = (v: unknown): Values => (JSON.parse(String(v)) ?? {}) as Values;
  const found: Row[] = t
    .prepare(
      `SELECT k.id, k.data, h.before, h.after FROM records k JOIN record_history h ON h.record_id = k.id
       WHERE k.space = ?1 AND k.collection = ?2 AND (h.before LIKE '%[vault: %' OR h.after LIKE '%[vault: %'
         OR h.before LIKE '%"purged"%' OR h.after LIKE '%"purged"%')`,
    )
    .all([c.space, c.slug]);
  for (const x of found) {
    const row = rows.get(String(x['id'])) ?? { data: parsed(x['data']), left: [] };
    row.left.push(
      ...Object.entries({ ...parsed(x['before']) }),
      ...Object.entries({ ...parsed(x['after']) }),
    );
    rows.set(String(x['id']), row);
  }
  if (rows.size === 0) return null;
  const all = [...rows.values()];
  const byName = new Map(all.map((row) => [nameOfKey(c, row.data), row]));
  for (const { line, name, key, values } of lines) {
    const row = byName.get(name);
    // A line that is no row of these can be one whose name went.
    const from = row === undefined ? all : [row];
    for (const [field, cell] of Object.entries(row === undefined ? key : values)) {
      if (isEmpty(cell) || same(cell, row?.data[field])) continue;
      if (from.some((r) => r.left.some(([f, v]) => f === field && fits(v, cell)))) return { line, field };
    }
  }
  return null;
}
