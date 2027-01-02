import { fitting, numberIn, place, short, tokensOf } from '../answer.ts';
import { ANSWER_TOKENS, wrong } from '../limits.ts';
import { rowText, rowsText, tableBy } from '../tables.ts';
import { OF_TABLES, Telling, listed, plural } from '../telling.ts';
import type { QueryResult, SheetQuery } from '../types.ts';
import { SumCheck } from '../xlsx/check.ts';
import type { Book } from '../xlsx/workbook.ts';
import { type Condition, doubtsOf } from './conditions.ts';
import { likelyText, signedOf } from './direction.ts';
import { Fields, comparedOf } from './fields.ts';
import { type Join, joinDoubts, joinOf } from './join.ts';
import { asked, choiceOf, withSums } from './choice.ts';
import { Reader } from './readings.ts';
import { sayColumns } from './say.ts';
import { type Output, isPutTogether } from './shapes.ts';
import { FIRST, type Skipped } from './skipped.ts';
import { mayHoldOthers } from './subtotals.ts';
import { unitsBeside } from './units.ts';

export { SHARE } from './shapes.ts';
const DEFAULT_LIMIT = 50;

/** Conditions compare the numbers alone, whatever they count. */
export function comparedUnits(q: Pick<SheetQuery, 'where'>, fields: Fields): string[] {
  const conditions = q.where ?? [];
  return conditions.flatMap((c) => {
    const f = fields.get(c.field);
    if (f.part !== null || c.op === 'empty' || c.op === 'not_empty' || f.column.units.length < 2) return [];
    const isOne = conditions.some((o) => o.field.toLowerCase() === `${c.field.toLowerCase()}.unit`);
    return isOne
      ? []
      : [
          `The condition on "${f.label}" compares ${f.column.units.length} units as if they were one: ${listed(f.column.units.map((u) => (u === '' ? 'no unit' : u)))}. Add one on "${f.label}.unit".`,
        ];
  });
}

/**
 * Answers a typed question about one table. All arithmetic is decimal, and all of it is here. The answer is worked out
 * as the table is most likely meant, and once more in each other way in which it can be read; where both agree nobody
 * is told of the other one. `tag`: of all that is read, for reading on. `second`: the other file that a lookup reads its
 * table from.
 */
export async function runQuery(book: Book, tag: string, q: SheetQuery, second?: Book): Promise<QueryResult> {
  const check = new SumCheck(book);
  const checkThere = second === undefined ? check : new SumCheck(second);
  const table = await tableBy(book, q.table, check, { readings: q.read ?? [], isKept: q.totals === 'keep' });
  const [telling, fields] = [new Telling(OF_TABLES), new Fields(table)];
  const { grid } = table;
  const isGrouped = q.measures !== undefined || q.groupBy !== undefined;
  const namesOfFigures = [...(q.groupBy ?? []), ...(q.measures ?? []).flatMap((m) => m.column ?? [])];
  const usedNames = [...(q.where ?? []).map((c) => c.field), ...namesOfFigures];
  let join: Join | null = null;
  if (q.lookup !== undefined) {
    const { lookup } = q;
    const other = await tableBy(second ?? book, lookup.table, checkThere);
    const before = new Fields(table);
    // Whoever only asks whether there is a partner gets just that from a row without one.
    const isAskedFor = ({ op }: Condition): boolean => op === 'empty' || op === 'not_empty';
    const isUsed = [
      ...(q.where ?? []).filter((c) => !isAskedFor(c)).map((c) => c.field),
      ...namesOfFigures,
    ].some((n) => !before.has(n));
    join = joinOf({ lookup, fields, other, isUsed });
  }
  const reader = new Reader(q, fields, join);
  let choice = choiceOf(
    table,
    q,
    asked(table, q, fields, (rows) => reader.meeting(rows)),
  );
  let main = reader.read(choice.rows);
  const isWeighed = isGrouped && q.totals !== 'keep';
  const own = (q.measures ?? []).map((m) => {
    const f = m.column === undefined ? null : fields.get(m.column);
    return f === null || f.isTaken ? null : f.column.column - table.range.left;
  });
  const measured = own.includes(null) ? undefined : own.flatMap((c) => c ?? []);
  const groupsOf = (): number[][] => main.out.groups.map((g) => g.map((r) => r.at));
  if (isWeighed) {
    // A total that the conditions kept beside its parts, whatever the rest of the table looks like.
    const sums = table.among(groupsOf(), measured);
    const before = choice;
    if (sums.size > 0) choice = withSums(table, q, choice, sums);
    if (choice.rows !== before.rows) main = reader.read(choice.rows);
  }
  const signed = signedOf(q, fields, main.kept);
  if (signed.sure.size > 0) {
    fields.signed = signed.sure;
    main = reader.read(choice.rows);
  }
  const { kept, out, skipped } = main;
  if (kept.length === 0 && choice.leftOut.length > 0 && (q.where ?? []).length > 0) {
    // Whoever asks for the total by its name hears where it is, also when the totals were to be left out.
    const totals = reader.meeting(choice.leftOut);
    if (totals.length > 0 && choice.isNamed(totals))
      throw wrong(
        `only totals meet these conditions: ${rowsText(table, totals)}. Say totals: "keep" to read them`,
      );
    if (totals.length > 0) telling.note(`Only totals meet these conditions: ${rowsText(table, totals)}.`);
  }

  const pairs = join === null ? { doubts: [], notes: [] } : joinDoubts(join, main.alone, kept);
  const others = reader.others(main, choice);
  const bySign = signed.likely.size === 0 ? null : reader.withSigns(main, choice.rows, signed.likely);
  const uneven =
    grid.uneven.size === 0 ? [] : choice.rows.filter((at) => grid.uneven.has(grid.rowNumber(at)));
  telling.settle('file', [...book.doubts, ...(second?.doubts ?? [])]);
  telling.settle('totals', others.totals);
  telling.settle('rows', [
    ...[...table.doubts, ...(join?.other.doubts ?? []), ...others.rows, ...pairs.doubts],
    ...(uneven.length === 0
      ? []
      : [
          `${plural(uneven.length, 'line')} ${uneven.length === 1 ? 'has' : 'have'} more or fewer fields than the others, so ${uneven.length === 1 ? 'its' : 'their'} values may stand in the wrong column: ${rowsText(table, uneven)}.`,
        ]),
  ]);
  telling.settle('compared', [
    ...(q.where ?? []).flatMap((c) => doubtsOf(c.op, c.value, comparedOf(fields.get(c.field)))),
    ...comparedUnits(q, fields),
    ...signed.doubts,
    ...(bySign === null ? [] : [likelyText(signed.likely, bySign)]),
    ...others.names,
    ...out.doubts,
  ]);
  const measures = (q.measures ?? []).map((m) => ({
    m,
    field: m.column === undefined ? null : fields.get(m.column),
  }));
  const counted = unitsBeside({
    ...{ measures, groups: out.groups, other: join?.other ?? null, table },
    isRanked: (q.sort ?? []).some((s) =>
      measures.some(({ m }) => m.as.toLowerCase() === s.field.toLowerCase()),
    ),
  });
  telling.settle('unit', counted.doubts);
  const quiet = choice.quiet(others.told);
  if (quiet.length > 0)
    telling.note(`${plural(quiet.length, 'total row')} left out: ${rowsText(table, quiet)}.`);
  if (isWeighed)
    telling.note(
      ...mayHoldOthers({
        ...{ table, groups: groupsOf(), columns: measured },
        told: new Set([...others.told, ...choice.isAsked]),
        without: (rows) => reader.without(main, choice.rows, rows),
      }),
    );
  if (choice.isAsked.length > 0)
    telling.note(`The conditions name totals, so these were read: ${rowsText(table, choice.isAsked)}.`);
  sayColumns(
    [
      ...usedNames.map((n) => ({ ...fields.get(n), isMeasured: isPutTogether(q, n) })),
      ...(isGrouped ? [] : out.columns).map((n) => ({ ...fields.get(n), isMeasured: true })),
      // The order says which row comes first, also by a column that is not shown.
      ...(isGrouped ? [] : (q.sort ?? [])).map((s) => fields.get(s.field)),
    ],
    telling,
    { table, rows: new Set(kept.map((r) => r.at)) },
  );
  telling.settle('cells', [
    ...(skipped.count === 0
      ? []
      : [
          `${plural(skipped.count, 'cell')} could not be used as ${skipped.count === 1 ? 'it stands' : 'they stand'}. leftOut lists ${skipped.count === 1 ? 'it' : 'them'}.`,
        ]),
    ...check.doubts,
    ...(checkThere === check ? [] : checkThere.doubts),
    ...(q.visibleOnly === true && grid.hidesRows
      ? [
          `The sheet hides every row that does not say otherwise, and ${plural(kept.length, 'row')} here ${kept.length === 1 ? 'says' : 'say'} nothing.`,
        ]
      : []),
  ]);
  telling.note(...table.notes, ...(join?.other.notes ?? []), ...book.notes);
  telling.note(...(second?.notes ?? []), ...pairs.notes);
  telling.note(...signed.notes, ...out.notes, ...counted.notes, ...others.notes);
  if (q.visibleOnly !== true && grid.hidesRows)
    telling.note(
      'The sheet hides every row that does not say otherwise, so rows that it hides are counted here.',
    );
  if (book.calc === 'manual' || second?.calc === 'manual')
    telling.note('The workbook calculates by hand, so results of formulas were not used.');
  return page(q, tag, out, {
    skipped,
    telling,
    totalsLeftOut: choice.leftOut.slice(0, FIRST).map((at) => rowText(table, at)),
    hidden: new Set(kept.flatMap((r) => (grid.isHidden(grid.rowNumber(r.at)) ? [r.at] : []))).size,
  });
}

/** Cuts the answer to what a model may get at once, and says how to read on. */
function page(
  q: SheetQuery,
  tag: string,
  out: Output,
  o: { skipped: Skipped; telling: Telling; totalsLeftOut: string[]; hidden: number },
): QueryResult {
  const [from, skippedFrom] = [numberIn(q.after, tag, 'r'), numberIn(q.after, tag, 'l')];
  const isList = q.after !== undefined && skippedFrom > 0;
  const first = o.skipped.part(skippedFrom);
  const base: QueryResult = {
    ...{ columns: out.columns, rows: [], total: out.rows.length },
    ...{ exact: o.telling.isExact, units: out.units, hiddenRowsIncluded: o.hidden },
    totalsLeftOut: o.totalsLeftOut,
    leftOut: {
      ...{ count: o.skipped.count, first },
      ...(skippedFrom + first.length < o.skipped.count
        ? { next: place(tag, 'l', skippedFrom + first.length) }
        : {}),
    },
    notes: o.telling.lines().map((n) => short(n, 400)),
  };
  if (isList) return base;
  const asked = out.rows.slice(from, from + (q.limit ?? DEFAULT_LIMIT));
  const rows = fitting(asked, ANSWER_TOKENS - tokensOf(base) - 40);
  if (rows.length === 0 && asked.length > 0)
    throw wrong('one row is too long for an answer. Name the columns you need');
  const next = from + rows.length;
  return { ...base, rows, ...(next < out.rows.length ? { next: place(tag, 'r', next) } : {}) };
}
