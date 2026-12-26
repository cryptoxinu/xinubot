import type { Block, Json, JsonObject, ListBlock, TableBlock } from '@xinu/proto';
import { isComputed } from './derive.ts';
import { signedAct } from './labels.ts';
import type { Report } from './report.ts';
import { fold, isEmpty, same, textOf } from './rows.ts';
import type { SourceRow, SourceRows } from './source-query.ts';

type WithRows = ListBlock | TableBlock;
type Given = JsonObject & { cells?: JsonObject };

/** What a row of a table has beside its cells. */
const OF_A_TABLE: readonly string[] = ['group', 'tag', 'readAt'];

export const namesSource = (b: Block): b is WithRows & { source: string } =>
  (b.type === 'list' || b.type === 'table') && b.source !== undefined;

/**
 * A list or a table with the rows of its source, in their order. A row that the bot sent beside it only lends what the
 * source does not hold: why it stands out, what a tap does. Done a second time with what came out, it is the same.
 */
export function withRowsOf<B extends WithRows>(b: B, from: SourceRows, report: Report): B {
  const own = b.rows as unknown as Given[];
  const path = `blocks.${b.id}.rows`;
  const taken = new Set<number>();
  const lent = from.rows.map((row) => {
    const i = lenderOf(row, own, taken);
    if (i >= 0) taken.add(i);
    return i;
  });
  for (const i of own.keys()) if (!taken.has(i)) report.mended(`${path}[${i}]`, 'from_source', null);
  // What a tap on every row does, it does on a new row too.
  const [shared] = own.map((r) => r['action']);
  const action = own.every((r) => r['action'] === shared) ? shared : undefined;
  let added = 0;
  const rows = from.rows.map((row, n) => {
    const i = lent[n] ?? -1;
    if (i < 0) added++;
    const given: Given = i < 0 ? (action === undefined ? {} : { action }) : (own[i] ?? {});
    return filled(b.type, row, given, from, `${path}[${i}]`, report);
  });
  if (added > 0 && own.length > 0) report.mended(path, 'from_source', rows);
  if (b.type === 'table') checkColumns(b, rows, from, report);
  return { ...b, rows } as unknown as B;
}

/** The row that the bot sent for this one: of the same id, else of the same name. */
function lenderOf(row: SourceRow, own: readonly Given[], taken: ReadonlySet<number>): number {
  const byId = own.findIndex((r, i) => !taken.has(i) && textOf(r['id']) === row.id);
  if (byId >= 0) return byId;
  const name = fold(row.title);
  return own.findIndex(
    (r, i) => !taken.has(i) && fold(textOf(r['title'] ?? Object.values(r.cells ?? {})[0])) === name,
  );
}

function filled(
  type: WithRows['type'],
  row: SourceRow,
  given: Given,
  { holds, fields }: SourceRows,
  path: string,
  report: Report,
): JsonObject {
  const { id, cells, ...places } = row;
  const { cells: said = {}, ...more } = given;
  const isTable = type === 'table';
  const held: JsonObject = Object.fromEntries(
    Object.entries(places).filter(([k]) => !isTable || OF_A_TABLE.includes(k)),
  );
  /** What the bot says of a thing that the source holds is worth nothing, also where the source has it empty. */
  const lends = (o: JsonObject, owned: (k: string) => boolean, now: JsonObject, at: string): JsonObject =>
    Object.fromEntries(
      Object.entries(o).filter(([k, v]) => {
        if (!owned(k)) return true;
        if (!same(now[k] ?? null, v) && !(isEmpty(now[k]) && isEmpty(v)))
          report.mended(`${at}.${k}`, 'from_source', now[k] ?? null);
        return false;
      }),
    );
  const isHeld = (k: string): boolean =>
    k === 'id' || k === 'isTotal' || k in held || (holds as readonly string[]).includes(k);
  const rest = lends(more, isHeld, { ...held, id: given['id'] ?? id }, path);
  const own = lends(said, (k) => fields.includes(k), cells, `${path}.cells`);
  // A title that asks to approve something has no button of ours beside it.
  const act = 'action' in rest && signedAct(row.title) === 'approval' ? without(rest, 'action') : rest;
  const all: JsonObject = { ...own, ...cells };
  return { ...act, ...held, id, ...(isTable || Object.keys(all).length > 0 ? { cells: all } : {}) };
}

const without = (o: JsonObject, key: string): JsonObject =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** A column of a table is a field of the source, unless code works it out or the bot gave its cells. */
function checkColumns(b: TableBlock, rows: readonly JsonObject[], from: SourceRows, report: Report): void {
  const known = new Set([
    ...from.fields,
    ...rows.flatMap((r) => Object.keys((r['cells'] ?? {}) as Record<string, Json>)),
  ]);
  for (const [i, c] of b.columns.entries())
    if (!isComputed(c) && !known.has(c.key))
      report.fault(
        `blocks.${b.id}.columns[${i}].key`,
        'no_such_field',
        `the source has no field ${JSON.stringify(c.key)}. Its fields: ${from.fields.join(', ')}`,
      );
}
