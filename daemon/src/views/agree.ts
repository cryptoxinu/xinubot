import type { Block, Json, TableBlock, Value, View, Worked } from '@xinu/proto';
import {
  type Amount,
  CURRENCIES,
  NUMBER,
  amountOf,
  canonical,
  momentOf,
  sayAmount,
  tidy,
} from './numbers.ts';
import type { Report } from './report.ts';
import { type Row, blockRows, fold, isEmpty, isWorked, omit, same, textOf } from './rows.ts';
import { workedAt } from './sums.ts';

/**
 * What a view says of its own figures (R-405). Code vouches for the figures that name a rule and for no other. A number
 * that the bot wrote is never changed and never taken out. One clear case is asked about once: a typed total beside the
 * one complete list or column that it can be of. Of all else the bot gets at most one line, and the view is drawn.
 */

/** A list, or a column of a table, with amounts in one unit. */
interface Column extends Amount {
  block: string;
  field: string;
  /** Every row is here and was read, and none of them is to be chosen. */
  whole: boolean;
}

/** Words that alone, as a label, mean the whole: "Total", and neither "Total budget" nor "Gesamtmiete". */
const TOTAL =
  /^(the )?(grand |sub-?)?(total|sum|in all|in total|altogether|all together|summe|gesamt|insgesamt|gesamtsumme|zusammen|totale|totaal)[:.]?$/iu;
const isTotal = (label: string | undefined): boolean => TOTAL.test((label ?? '').trim());

/** The field that names a row. */
const nameIn = (b: Block): string => (b.type === 'table' ? (b.columns[0]?.key ?? 'title') : 'title');

function columnsOf(view: View): Column[] {
  const lacks = view.blocks.some((b) => b.type === 'left_out');
  return view.blocks.flatMap((b): Column[] => {
    if (b.type !== 'list' && b.type !== 'table') return [];
    const name = nameIn(b);
    const rows = (blockRows(view, b) ?? []).filter((r) => !isTotal(textOf(r[name])));
    const complete =
      ![b.more, b.where, b.source].some((x) => x !== undefined) &&
      !lacks &&
      rows.length > 1 &&
      !b.rows.some((r) => r.pick === true || r.state === 'not_checked');
    const fields =
      b.type === 'list'
        ? [{ key: 'end', unit: b.unit ?? '' }]
        : b.columns
            .filter((c) => !['percent', 'share', 'score', 'date', 'time'].includes(c.kind ?? ''))
            .map((c) => ({ key: c.key, unit: c.unit ?? '' }));
    return fields.flatMap(({ key, unit }): Column[] => {
      const read = rows.map((r) => amountOf(r[key]));
      const found = read.filter((a) => a !== null);
      const units = new Set(found.map((a) => canonical(a.unit === '' ? unit : a.unit)));
      const [only = ''] = units;
      const years = only === '' && found.every((a) => Number.isInteger(a.n) && a.n > 1900 && a.n < 2100);
      if (units.size !== 1 || years) return [];
      const n = tidy(found.reduce((s, a) => s + a.n, 0));
      return [{ block: b.id, field: key, n, unit: only, whole: complete && found.length === rows.length }];
    });
  });
}

/** The one column that a total in this unit can be of. With a second one, only the bot knows which. */
function columnFor(columns: readonly Column[], unit: string): Column | undefined {
  const [one, ...more] = columns.filter((c) => fold(canonical(c.unit)) === fold(canonical(unit)));
  return one?.whole === true && more.length === 0 ? one : undefined;
}

/** Whether a typed number is this one, or this one rounded. */
function agrees(typed: number, text: Json, n: number): boolean {
  const places = /[.,](\d{1,2})(?!\d)/.exec(textOf(text))?.[1]?.length ?? 0;
  return Math.abs(Math.abs(typed) - Math.abs(n)) < 10 ** -places;
}

const ruleOf = ({ block, field }: Column): string => JSON.stringify({ rule: 'sum', of: { block, field } });

/** Asks once about a typed total that is not what its rows make. Sent again as it was, it stands. */
export function questionTotals(view: View, report: Report): void {
  const columns = columnsOf(view);
  for (const b of view.blocks) {
    if (b.type !== 'stat' || isWorked(b.value) || !isTotal(b.label)) continue;
    const typed = amountOf(b.value);
    const unit = canonical(typed === null || typed.unit === '' ? (b.unit ?? '') : typed.unit);
    const one = typed === null ? undefined : columnFor(columns, unit);
    if (typed === null || one === undefined) continue;
    const path = `blocks.${b.id}.value`;
    if (agrees(typed.n, b.value, one.n)) report.typed(path);
    else
      report.ask(
        path,
        'wrong_number',
        `it says ${sayAmount(typed.n, unit)}, and the rows of ${one.block} make ${sayAmount(one.n, one.unit)}`,
        `If it is of those rows, let code work it out with \`value\`: ${ruleOf(one)}`,
      );
  }
}

/**
 * The row "Total" of a table or a list. Where it is the sum of the others it becomes the foot of the table. Else it is
 * asked about once and stands, and no rule counts it with the rows that it is a total of.
 */
export function withTotalRows(view: View, report: Report): View {
  let now = view;
  for (const b of view.blocks) {
    if ((b.type !== 'list' && b.type !== 'table') || b.rows.length < 3) continue;
    const name = nameIn(b);
    const rows = (blockRows(view, omit(b, 'where') as Block) ?? []).map((row, i) => ({ row, i }));
    const found = rows.filter(({ row }) => isTotal(textOf(row[name])));
    const [last] = found;
    if (last === undefined || found.length > 1) continue;
    const sums = new Map(columnsOf(view).flatMap((c) => (c.block === b.id ? [[c.field, c]] : [])));
    const typed = Object.entries(last.row).flatMap(([field, v]) => {
      const a = field === name ? null : amountOf(v);
      return a === null ? [] : [{ field, v, n: a.n, sum: sums.get(field) }];
    });
    const other = typed.find((t) => t.sum?.whole === true && !agrees(t.n, t.v, t.sum.n));
    if (other?.sum !== undefined)
      report.ask(
        `blocks.${b.id}.rows[${last.i}].${other.field}`,
        'wrong_number',
        `it says ${sayAmount(other.n, other.sum.unit)}, and the other rows make ${sayAmount(other.sum.n, other.sum.unit)}`,
        b.type === 'table'
          ? `If it is their sum, put \`total\`: ["${other.field}"] in place of the row`
          : `If it is their sum, leave the row out and say it in \`aside\`: ${ruleOf(other.sum)}`,
      );
    const exact = typed.length > 0 && typed.every((t) => t.sum?.whole === true && t.sum.n === t.n);
    now =
      exact && b.type === 'table'
        ? asFoot(
            now,
            b,
            last.i,
            typed.map((t) => t.field),
            report,
          )
        : notCounted(
            now,
            b,
            { field: name, not: textOf(last.row[name]) },
            typed.map((t) => t.field),
          );
  }
  return now;
}

function asFoot(view: View, b: TableBlock, at: number, fields: string[], report: Report): View {
  const total = [...new Set([...(b.total ?? []), ...fields])];
  const table = { ...b, rows: b.rows.filter((_, i) => i !== at), total };
  report.mended(`blocks.${b.id}.rows`, 'total_row', null);
  return { ...view, blocks: view.blocks.map((x) => (x.id === b.id ? table : x)) };
}

/** Each rule over this block leaves its own total out. */
function notCounted(view: View, b: Block, where: { field: string; not: string }, fields: string[]): View {
  const put = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(put);
    if (typeof v !== 'object' || v === null) return v;
    const now = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, put(x)]));
    const { rule, of } = v as Partial<Worked>;
    return rule !== undefined && of?.block === b.id && !('where' in now) ? { ...now, where } : now;
  };
  const blocks = (put(view.blocks) as Block[]).map((x): Block => {
    if (x.id !== b.id || x.type !== 'table' || x.total === undefined) return x;
    const total = x.total.filter((key) => !fields.includes(key));
    return total.length === 0 ? omit(x, 'total') : { ...x, total };
  });
  return { ...view, blocks, ...(view.aside === undefined ? {} : { aside: put(view.aside) as Value }) };
}

/** The result of each figure that names a rule, and each foot of a table, with its place. */
export function resultsOf(view: View): ReadonlyMap<string, Json> {
  const feet = view.blocks.flatMap((b) =>
    b.type === 'table' ? (b.foot ?? []).map((f, i) => [`blocks.${b.id}.foot[${i}]`, f.result] as const) : [],
  );
  const all = [...[...workedAt(view)].map((w) => [w.path, w.value.result] as const), ...feet];
  return new Map(all.flatMap(([path, v]) => (v === undefined ? [] : [[path, v]])));
}

/** What the bot gave for such a figure where code has worked out another. The one of code is drawn. */
export function tellWorked(sent: View, now: View, stood: ReadonlyMap<string, Json>, report: Report): void {
  const own = resultsOf(now);
  for (const [path, typed] of resultsOf(sent)) {
    const is = own.get(path);
    if (is === undefined || same(typed, is) || stood.get(path) === typed) continue;
    const [a, b] = [amountOf(typed), amountOf(is)];
    if (a === null || b === null || !agrees(a.n, typed, b.n)) report.typed(path, { sent: typed, is });
  }
}

const SAID = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,:/-])(?:(?<front>[€$£¥]|(?:${CURRENCIES})(?=\s))\s?)?(?<number>${NUMBER})(?![\p{N}:/]|[.,]\d)\s?(?<unit>[€$£¥%]|\p{L}+)?`,
  'gu',
);
const amountsIn = (text: string): Amount[] =>
  [...text.matchAll(SAID)].flatMap(({ groups: { front = '', number = '', unit = '' } = {} }) => {
    const a = amountOf(`${number} ${front === '' ? unit : front}`);
    return a === null ? [] : [{ n: a.n, unit: canonical(a.unit) }];
  });

const SENTENCES = /[^.!?\n]+(?:[.!?](?!\s|$)[^.!?\n]*)*/gu;
const SAYS_ALL =
  /(?<!\p{L})(total|in all|altogether|together|adds? up to|comes? to|costs?|makes?|spent|paid|summe|insgesamt|gesamt|zusammen|kostet|kosten|macht|ausgegeben|bezahlt|gezahlt)(?!\p{L})/iu;
/** Words by which a number is of something beside the rows. */
const OF_ELSE =
  /(?<!\p{L})(budget|limit|deposit|plan|planned|last|previous|if|with|without|letzt\p{L}*|voriges|kaution|wenn|mit|ohne)(?!\p{L})/iu;
/** Words by which a number speaks of what code would work out of two values. */
const OF_TWO =
  /(?<!\p{L})(left|remaining|remains|rest|to go|until|till|per|each|übrig|verbleib\p{L}*|bis|noch|pro|je)(?!\p{L})/iu;

/** Marks the figures that the bot typed though code could have worked them out, and finds at most one to look at. */
export function lookThrough(view: View, today: string, report: Report): void {
  const columns = columnsOf(view);
  const hold = (text: string, path: string, always = false): void => {
    for (const [sentence] of text.matchAll(SENTENCES)) {
      const all = amountsIn(sentence);
      for (const a of all) {
        const one = columnFor(columns, a.unit);
        if (one === undefined) continue;
        if (all.some((x) => x.unit === a.unit && agrees(x.n, x.n, one.n))) report.typed(path);
        else if ((always || SAYS_ALL.test(sentence)) && !OF_ELSE.test(sentence) && !isOfARow(view, one, a.n))
          report.lookAt(
            `${path} says ${sayAmount(a.n, a.unit)}, and the rows of ${one.block} make ${sayAmount(one.n, one.unit)}. Both stand; change one only if they mean the same.`,
          );
      }
    }
  };
  for (const b of view.blocks) {
    const at = `blocks.${b.id}`;
    if (b.type === 'stat') lookAtStat(b, at, columns, report);
    if (b.type === 'list') lookAtDays(b, today, report);
    if (b.type === 'list' || b.type === 'table') lookAtCount(b, at, report);
  }
  lookAtShares(view, report);
  hold(view.title, 'title', true);
  for (const b of view.blocks) {
    const o = b as unknown as Row;
    // "Total cost" over 900 EUR reads as one sentence.
    if (b.type === 'stat' && !isWorked(b.value) && !isTotal(b.label))
      hold(`${b.label ?? ''}: ${textOf(b.value)} ${b.unit ?? ''}`, `blocks.${b.id}.value`);
    for (const key of b.type === 'text' ? ['strong', 'text'] : ['title', 'aside', 'note', 'means'])
      if (typeof o[key] === 'string') hold(o[key], `blocks.${b.id}.${key}`);
  }
}

const isOfARow = (view: View, { block, field }: Column, n: number): boolean =>
  (view.blocks.find((b) => b.id === block) as { rows?: Row[] } | undefined)?.rows?.some((r) => {
    const cells = typeof r['cells'] === 'object' ? (r['cells'] as Row) : {};
    return amountOf(r[field] ?? cells[field])?.n === n;
  }) === true;

/** "Left of 1,000 EUR" over 415, beside rows that make 785. */
function lookAtStat(
  b: Extract<Block, { type: 'stat' }>,
  at: string,
  columns: readonly Column[],
  report: Report,
): void {
  if (b.change !== undefined && !isWorked(b.change) && amountOf(b.change) !== null)
    report.typed(`${at}.change`);
  const typed = isWorked(b.value) ? null : amountOf(b.value);
  if (typed === null || isWorked(b.value)) return;
  const words = `${b.label ?? ''} ${b.unit ?? ''} ${typeof b.note === 'string' ? b.note : ''}`;
  if (!OF_TWO.test(words)) return;
  report.typed(`${at}.value`);
  const unit = canonical(typed.unit === '' ? (b.unit ?? '') : typed.unit);
  const of = amountsIn(words).find((a) => a.unit === unit);
  const one = of === undefined ? undefined : columnFor(columns, unit);
  if (of === undefined || one === undefined) return;
  const rest = tidy(of.n - one.n);
  if (!agrees(typed.n, b.value, rest))
    report.lookAt(
      `${at}.value says ${sayAmount(typed.n, unit)}, and ${sayAmount(of.n, unit)} less the rows of ${one.block} is ${sayAmount(rest, unit)}. The rule \`left\` works it out.`,
    );
}

/** "27 days" at the end of a row whose day is in twelve. */
function lookAtDays(b: Extract<Block, { type: 'list' }>, today: string, report: Report): void {
  const now = momentOf(today)?.day ?? null;
  for (const [i, r] of b.rows.entries())
    for (const key of ['end', 'endNote'] as const) {
      const n = /^(?:in )?(\d+) (?:days?|tagen?)\b/i.exec(textOf(r[key] as Json))?.[1];
      const day = momentOf(r.at)?.day ?? null;
      if (n === undefined || day === null || now === null) continue;
      const path = `blocks.${b.id}.rows[${i}].${key}`;
      report.typed(path);
      if (Number(n) !== day - now)
        report.lookAt(`${path} says ${n} days, and it is ${day - now} days to ${textOf(r.at)}.`);
    }
}

/** "3 of 5 done" or "14" over a list with other rows. */
function lookAtCount(b: Extract<Block, { type: 'list' | 'table' }>, at: string, report: Report): void {
  const text = isWorked(b.aside) || b.aside === undefined ? '' : String(b.aside).trim();
  const [, first, all] =
    /^(\d+)(?:\s*(?:of|\/)\s*(\d+))?(?: (?:rows?|items?|entries|in all|done))?$/.exec(text) ?? [];
  if (first === undefined || b.more !== undefined || b.where !== undefined || b.source !== undefined) return;
  report.typed(`${at}.aside`);
  if (Number(all ?? first) !== b.rows.length)
    report.lookAt(`${at}.aside says ${text}, and there are ${b.rows.length} rows.`);
}

const SHARES = /\b(share|split|part|portion|anteil)\b/i;
/** Shares of one whole that do not make 100. */
function lookAtShares(view: View, report: Report): void {
  for (const b of view.blocks) {
    const lists: [string, (Json | undefined)[]][] =
      b.type === 'table'
        ? b.columns
            .filter((c) => (c.kind === 'percent' || c.unit === '%') && SHARES.test(c.title))
            .map((c) => [c.key, b.rows.map((r) => r.cells[c.key])])
        : b.type === 'list'
          ? (['end', 'endNote'] as const).map((k) => [k, b.rows.map((r) => r[k] as Json | undefined)])
          : b.type === 'chart' && b.unit === '%' && b.kind === 'bars' && SHARES.test(b.title ?? '')
            ? [['series', b.series[0]?.values ?? []]]
            : [];
    for (const [key, list] of lists) {
      const whole = b.type === 'list';
      const read = list.map((v) => (whole ? shareIn(textOf(v)) : (amountOf(v)?.n ?? null)));
      if (read.length < 2 || read.some((n) => n === null || n < 0)) continue;
      const sum = tidy(read.reduce<number>((s, n) => s + (n ?? 0), 0));
      if (Math.abs(sum - 100) > Math.max(1, read.length / 2))
        report.lookAt(`the shares in blocks.${b.id}, ${key}, make ${sayAmount(sum, '%')} and not 100%.`);
    }
  }
}
function shareIn(text: string): number | null {
  const n = /^(\d+(?:[.,]\d+)?)\s?% of (?:it|the total|all|the whole)$/.exec(text)?.[1];
  return n === undefined ? null : Number(n.replace(',', '.'));
}

interface Said {
  block: string;
  path: string;
  title: string;
  row: Row;
}

/** The same thing told twice in one view (R-406, point 7): two times are asked about once, two prices are a line. */
export function checkCopies(view: View, report: Report): void {
  const all = view.blocks.flatMap((b): Said[] => {
    if (!['list', 'table', 'timeline', 'calendar'].includes(b.type)) return [];
    if (b.type === 'calendar' && b.rows !== undefined) return [];
    const name = nameIn(b);
    return (blockRows(view, b) ?? []).map((row, i) => ({
      block: b.id,
      path: `blocks.${b.id}.rows[${i}]`,
      title: fold(textOf(row[name])).trim(),
      row,
    }));
  });
  const byTitle = Map.groupBy(
    all.filter((s) => s.title.length > 2),
    (s) => s.title,
  );
  for (const [first, ...more] of byTitle.values()) {
    if (first === undefined) continue;
    for (const other of more) {
      if (other.block === first.block) continue;
      // The same name on two days is two things.
      const [a, b] = [momentOf(first.row['at'])?.day, momentOf(other.row['at'])?.day];
      if (typeof a === 'number' && typeof b === 'number' && a !== b) continue;
      const time = ['at', 'until'].find((k) => differs(first.row[k], other.row[k]));
      const key = time ?? ['end', 'price', 'cost', 'amount'].find((k) => differs(first.row[k], other.row[k]));
      if (key === undefined) continue;
      const says = `${key} is ${textOf(other.row[key])} here and ${textOf(first.row[key])} in the block ${first.block}`;
      if (time === undefined) report.lookAt(`${other.path}: ${says}.`);
      else report.ask(`${other.path}.${key}`, 'two_copies', says, 'Tell it once, or the same twice');
    }
  }
}

function differs(a: Json | undefined, b: Json | undefined): boolean {
  if (isEmpty(a) || isEmpty(b) || same(a, b)) return false;
  const [s, t] = [momentOf(a), momentOf(b)];
  if (s !== null && t !== null) {
    if (s.minute !== null && t.minute !== null && s.minute !== t.minute) return true;
    return s.day !== null && t.day !== null && s.day !== t.day;
  }
  const [x, y] = [amountOf(a), amountOf(b)];
  return x !== null && y !== null && canonical(x.unit) === canonical(y.unit) && x.n !== y.n;
}
