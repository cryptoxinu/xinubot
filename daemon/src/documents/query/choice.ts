import type { Table, Unsure } from '../tables.ts';
import type { SheetQuery } from '../types.ts';
import type { Fields } from './fields.ts';

/** Which rows an answer is worked out from, and which of them could be meant otherwise. */
export interface Choice {
  rows: number[];
  /** Totals that do not count. */
  leftOut: number[];
  /** Rows that nobody settled. */
  open: Unsure[];
  /** Totals that count because the conditions name them. */
  isAsked: number[];
  /** Whether a condition names one of these totals by its name. */
  isNamed(rows: readonly number[]): boolean;
  /** The totals left out of which no doubt speaks. */
  quiet(told: ReadonlySet<number>): number[];
}

export interface Asked {
  /** Totals of a kind that the question asks for, or that it keeps apart by a group for each kind. */
  kinds: Set<number>;
  /** Totals that a condition picks by their name. */
  named: Set<number>;
  /** Rows of data meet the conditions too, so a total among them would count them twice. */
  isBeside: boolean;
}

/** What the question itself says of the totals: by a condition on their name, or by a group for each kind. */
export function asked(
  t: Table,
  q: SheetQuery,
  fields: Fields,
  meeting: (rows: readonly number[]) => number[],
): Asked {
  const totals = [...t.totalRows, ...t.unsure.flatMap((u) => (u.kind === 'total' ? u.rows : []))].filter(
    (at) => t.signs.has(at),
  );
  const none = { kinds: new Set<number>(), named: new Set<number>(), isBeside: false };
  if (totals.length === 0) return none;
  const indexOf = (name: string): number | null => {
    const f = fields.get(name);
    return f.isTaken || f.part !== null ? null : f.column.column - t.range.left;
  };
  const picked = (q.where ?? [])
    .filter((c) => c.op === 'eq' || c.op === 'in' || c.op === 'contains')
    .map((c) => indexOf(c.field));
  const apart = (q.groupBy ?? []).map(indexOf);
  const says = (at: number, columns: readonly (number | null)[]): boolean =>
    columns.some((c) => c !== null && t.signs.get(at)?.includes(c) === true);
  const named = meeting(totals.filter((at) => says(at, picked)));
  const all = new Set(totals);
  return {
    named: new Set(named),
    kinds: new Set([...named, ...totals.filter((at) => says(at, apart))].filter((at) => t.kinds.has(at))),
    isBeside: named.length > 0 && meeting(t.rows.filter((at) => !all.has(at))).length > 0,
  };
}

export function choiceOf(t: Table, q: SheetQuery, a: Asked): Choice {
  const { grid } = t;
  const isSeen = (at: number): boolean => q.visibleOnly !== true || !grid.isHidden(grid.rowNumber(at));
  /** The rows that the question settles, and whether they count. */
  const settled = (at: number): boolean | null => {
    if (a.kinds.has(at)) return true;
    if (q.totals !== undefined) return q.totals === 'keep';
    return a.named.has(at) && !a.isBeside ? true : null;
  };
  const out = new Set<number>();
  const open: Unsure[] = [];
  for (const u of t.unsure) {
    const rows = u.kind === 'total' ? u.rows.filter((at) => settled(at) === null) : u.rows;
    if (u.kind === 'total') for (const at of u.rows) if (settled(at) === false) out.add(at);
    if (rows.length === 0) continue;
    if (u.isOut) for (const at of rows) out.add(at);
    open.push({ ...u, rows });
  }
  const proven = t.totalRows.filter((at) => settled(at) === true);
  const rows = [...(out.size === 0 ? t.rows : t.rows.filter((at) => !out.has(at))), ...proven];
  if (proven.length > 0) rows.sort((x, y) => x - y);
  const maybe = new Set(t.maybeRows);
  const leftOut = [
    ...t.totalRows.filter((at) => settled(at) !== true),
    ...[...out].filter((at) => maybe.has(at)),
  ].sort((x, y) => x - y);
  return {
    ...{ rows: rows.filter(isSeen), leftOut, open },
    isAsked: q.totals === 'keep' ? [] : [...a.named].filter((at) => !a.kinds.has(at) && settled(at) === true),
    isNamed: (all) => all.some((at) => a.named.has(at)),
    quiet: (told) => leftOut.filter((at) => !told.has(at)),
  };
}
