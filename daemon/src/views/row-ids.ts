import type { Block, Json, JsonObject, View } from '@xinu/proto';
import { isObject, nodeOf } from './form.ts';
import { ROWS_IN, rowsIn } from './one-row.ts';
import type { Report } from './report.ts';

/** The kinds whose rows can be tapped. The ids of options and of nodes are values that other fields name. */
const TAPPED = ['list', 'table', 'timeline', 'calendar'];
const { maxLength: MOST = 60 } = nodeOf('RowId');

/**
 * A tap names its row and not the block, so a row id is there once in a view. A row with an action gets one that carries
 * the id of its block; of two rows that the bot has called the same, the later ones do, and what points at them follows.
 */
export function withRowIds(view: View, report: Report): View {
  const used = new Set(view.blocks.flatMap((b) => (ofSource(b) ? rowsIn(b).map((r) => r['id']) : [])));
  const own = new Set(view.blocks.flatMap((b) => rowsIn(b).map((r) => r['id'])));
  const moved = new Map<string, Map<Json, string>>();
  const blocks = view.blocks.map((b): Block => {
    if (!TAPPED.includes(b.type) || ofSource(b)) return b;
    let n = 0;
    const free = (name: string): string => {
      for (let i = 1; ; i++) {
        const end = `_${name}${i === 1 ? '' : `_${i}`}`;
        const id = `${b.id.slice(0, Math.max(0, MOST - end.length))}${end}`.slice(-MOST);
        if (!used.has(id) && !own.has(id)) return id;
      }
    };
    const renamed: [string, string][] = [];
    const rows = rowsIn(b).map((r): JsonObject => {
      const { id } = r;
      if (id === undefined && r['action'] === undefined) return r;
      if (typeof id === 'string' && !used.has(id)) {
        used.add(id);
        return r;
      }
      const now = free(typeof id === 'string' ? id : `r${++n}`);
      used.add(now);
      if (typeof id === 'string') renamed.push([id, now]);
      return { ...r, id: now };
    });
    if (renamed.length > 0) {
      // What names a row by an id that one of them still has means that one, else the first that had it.
      const kept = new Set(rows.map((r) => r['id']));
      moved.set(b.id, new Map(renamed.toReversed().filter(([id]) => !kept.has(id))));
      report.mended(`blocks.${b.id}.rows`, 'told_apart', null, renamed.map((x) => x.join(' is ')).join(', '));
    }
    const changed = rows.some((r, i) => r !== rowsIn(b)[i]);
    return changed ? { ...b, [ROWS_IN[b.type] ?? 'rows']: rows } : b;
  });
  return moved.size === 0 ? { ...view, blocks } : (followed({ ...view, blocks }, moved) as View);
}

const ofSource = (b: Block): boolean => 'source' in b && b.source !== undefined;

/** "water.jan.cost" and a filter on `id` with the new name of the row. */
function followed(v: unknown, moved: ReadonlyMap<string, ReadonlyMap<Json, string>>): unknown {
  if (Array.isArray(v)) return v.map((x) => followed(x, moved));
  if (!isObject(v)) return v;
  const named = (x: unknown): unknown => {
    if (typeof x !== 'string') return followed(x, moved);
    const [block = '', ...rest] = x.split('.');
    const field = rest.pop();
    const row = moved.get(block)?.get(rest.join('.'));
    return row === undefined || field === undefined ? x : `${block}.${row}.${field}`;
  };
  // A figure names its block in `of`, a tap in `block`; else it is the block itself.
  const of = isObject(v['of']) ? v['of']['block'] : (v['block'] ?? v['id']);
  const ids = typeof of === 'string' ? moved.get(of) : undefined;
  const name = (x: Json): Json => ids?.get(x) ?? x;
  const filter = (f: JsonObject): JsonObject =>
    Object.fromEntries(
      Object.entries(f).map(([k, x]) => {
        if (k === 'is' || k === 'not') return [k, name(x)];
        return [k, k === 'oneOf' && Array.isArray(x) ? x.map(name) : x];
      }),
    );
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => {
      if ('rule' in v && (k === 'a' || k === 'b')) return [k, named(x)];
      if (k === 'where' && isObject(x) && x['field'] === 'id' && ids !== undefined) return [k, filter(x)];
      if (k === 'row' && 'op' in v) return [k, name(x)];
      return [k, followed(x, moved)];
    }),
  );
}
