import type { Block, Json, View } from '@xinu/proto';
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
import {
  type Row,
  Lacks,
  blockRows,
  countedRows,
  flat,
  fold,
  isEmpty,
  isWorked,
  judged,
  same,
  textOf,
} from './rows.ts';
import { workedAt } from './sums.ts';
import { isPlainTotal } from './total-names.ts';
import { agrees, isComplete, nameOf } from './total-rows.ts';
import { shortened } from './words.ts';

/**
 * What a view says of its own figures (R-405). Code vouches for the figures that name a rule and for no other. A number
 * that the bot wrote is never changed and never taken out. One clear case is asked about once: a typed total beside the
 * one complete list or column that it can be of. Of all else the bot gets at most one line, and the view is drawn.
 */

/** A list, or a column of a table, with amounts in one unit. */
interface Column extends Amount {
  block: string;
  field: string;
  /** Every row is here and was read, none of them is to be chosen, and none may be a total of the others. */
  whole: boolean;
  /** What the total rows beside them say. */
  totals: number[];
}

function columnsOf(view: View): Column[] {
  const lacks = view.blocks.some((b) => b.type === 'left_out');
  return view.blocks.flatMap((b): Column[] => {
    if (b.type !== 'list' && b.type !== 'table') return [];
    const rows = (countedRows(view, b) ?? []).map(judged(b));
    const totals = b.rows.filter((r) => r.isTotal === true).map(flat);
    const named = (r: Row): boolean => isPlainTotal(textOf(r[nameOf(b, r)]));
    const complete = isComplete(b) && !lacks && rows.length > 1 && !rows.some(named);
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
      const whole = complete && found.length === rows.length;
      const said = totals.flatMap((r) => amountOf(r[key])?.n ?? []);
      return [{ block: b.id, field: key, n, unit: only, whole, totals: said }];
    });
  });
}

/** The one column that a total in this unit can be of. With a second one, only the bot knows which. */
function columnFor(columns: readonly Column[], unit: string): Column | undefined {
  const [one, ...more] = columns.filter((c) => fold(canonical(c.unit)) === fold(canonical(unit)));
  return one?.whole === true && more.length === 0 ? one : undefined;
}

/** Whether a typed number is the sum of the rows, or what a total row beside them says. */
const isOf = (typed: number, text: Json, one: Column): boolean =>
  [one.n, ...one.totals].some((n) => agrees(typed, text, n));

const ruleOf = ({ block, field }: Column): string => JSON.stringify({ rule: 'sum', of: { block, field } });

/** Asks once about a typed total that is not what its rows make. Sent again as it was, it stands. */
export function questionTotals(view: View, report: Report): void {
  const columns = columnsOf(view);
  for (const b of view.blocks) {
    if (b.type !== 'stat' || isWorked(b.value) || !isPlainTotal(b.label)) continue;
    const typed = amountOf(b.value);
    const unit = canonical(typed === null || typed.unit === '' ? (b.unit ?? '') : typed.unit);
    const one = typed === null ? undefined : columnFor(columns, unit);
    if (typed === null || one === undefined) continue;
    const path = `blocks.${b.id}.value`;
    if (isOf(typed.n, b.value, one)) report.typed(path);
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
 * Asks once about each word that stands where a sum in the row needs a number: "included" beside a total. Code cannot
 * tell whether it means 0. Sent again as it was, it stands: the owner reads the word, and no such row is ranked. The
 * question is the same however many rows have the word, so that a change of other rows does not ask it anew.
 */
export function questionWords(view: View, report: Report): void {
  for (const b of view.blocks) {
    // What a source holds is no word of the bot.
    if (b.type !== 'table' || b.source !== undefined) continue;
    const lacks = new Lacks(b);
    const sums = b.columns.filter((c) => lacks.isSum(c.key));
    const asked = new Set<string>();
    for (const [i, r] of b.rows.entries()) {
      if (r.isTotal === true) continue;
      const own = lacks.of(r.cells);
      for (const sum of sums)
        for (const key of own.isPart(sum.key) ? own.in(sum.key) : []) {
          const word = textOf(r.cells[key]).trim();
          const both = JSON.stringify([key, fold(word)]);
          if (isEmpty(r.cells[key]) || asked.has(both)) continue;
          asked.add(both);
          report.ask(
            `blocks.${b.id}.rows[${i}].cells.${key}`,
            'word_in_sum',
            `${JSON.stringify(shortened(word, 40))} in ${JSON.stringify(key)} is no number, so ${JSON.stringify(sum.key)} does not count it and no row with it is ranked by it`,
            'If it costs nothing more, write 0 there in every such row',
          );
        }
    }
  }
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
const OF_ELSE = new RegExp(
  String.raw`(?<!\p{L})(?:${[
    'budget|limit|deposit|plan|planned|last|previous|if|with|without|letzt\\p{L}*|voriges|kaution|wenn|mit|ohne',
    "not|\\p{L}+n['’]t|except|excluding|excl|besides|plus|extra|nicht|kein\\p{L}*|außer|zuzüglich",
  ].join('|')})(?!\p{L})`,
  'iu',
);
/** Words by which a number speaks of what code would work out of two values. */
const OF_TWO =
  /(?<!\p{L})(left|remaining|remains|rest|to go|until|till|per|each|übrig|verbleib\p{L}*|bis|noch|pro|je)(?!\p{L})/iu;

/** Marks the figures that the bot typed though code could have worked them out, and finds at most one to look at. */
export function lookThrough(view: View, today: string, report: Report): void {
  const columns = columnsOf(view);
  lookAtSums(view, report);
  const hold = (text: string, path: string, always = false): void => {
    for (const [sentence] of text.matchAll(SENTENCES)) {
      const all = amountsIn(sentence);
      for (const a of all) {
        const one = columnFor(columns, a.unit);
        if (one === undefined) continue;
        if (all.some((x) => x.unit === a.unit && isOf(x.n, x.n, one))) report.typed(path);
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
    if (b.type === 'stat' && !isWorked(b.value) && !isPlainTotal(b.label))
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

/** A sum of the items beside an invoice that ends with another number: the tax is not in it. */
function lookAtSums(view: View, report: Report): void {
  for (const { path, value } of workedAt(view)) {
    if (value.rule !== 'sum' || value.where !== undefined || typeof value.result !== 'number') continue;
    const b = view.blocks.find((x) => x.id === value.of?.block);
    if (b?.type !== 'list' && b?.type !== 'table') continue;
    const last = b.rows
      .filter((r) => r.isTotal === true)
      .map(flat)
      .at(-1);
    const own = amountOf(last?.[value.of?.field ?? 'end']);
    if (last === undefined || own === null || agrees(own.n, own.n, value.result)) continue;
    const unit = own.unit === '' ? (value.unit ?? '') : own.unit;
    report.lookAt(
      `${path} is ${sayAmount(value.result, unit)}, without the total rows of ${b.id}. Its row ${JSON.stringify(textOf(last[nameOf(b, last)]))} says ${sayAmount(own.n, unit)}. If you mean that number, write it as it stands there.`,
    );
  }
}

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
  const count = b.rows.filter((r) => r.isTotal !== true).length;
  if (![count, b.rows.length].includes(Number(all ?? first)))
    report.lookAt(`${at}.aside says ${text}, and there are ${count} rows.`);
}

const SHARES = /\b(share|split|part|portion|anteil)\b/i;
/** Shares of one whole that do not make 100. */
function lookAtShares(view: View, report: Report): void {
  for (const b of view.blocks) {
    const rows = 'rows' in b && Array.isArray(b.rows) ? b.rows.filter((r) => r.isTotal !== true) : [];
    const lists: [string, (Json | undefined)[]][] =
      b.type === 'table'
        ? b.columns
            .filter((c) => (c.kind === 'percent' || c.unit === '%') && SHARES.test(c.title))
            .map((c) => [c.key, rows.map((r) => flat(r)[c.key])])
        : b.type === 'list'
          ? ['end', 'endNote'].map((k) => [k, rows.map((r) => flat(r)[k])])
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
  /** The heading of its block. */
  under: string;
  /** The rows of its block are those of a source. */
  held: boolean;
  row: Row;
}

/** The same thing told twice in one view (R-406, point 7): two times are asked about once, two prices are a line. */
export function checkCopies(view: View, report: Report): void {
  const all = view.blocks.flatMap((b): Said[] => {
    if (!['list', 'table', 'timeline', 'calendar'].includes(b.type)) return [];
    if (b.type === 'calendar' && b.rows !== undefined) return [];
    return (blockRows(view, b) ?? []).flatMap((row, i) =>
      row['isTotal'] === true
        ? []
        : [
            {
              block: b.id,
              path: `blocks.${b.id}.rows[${i}]`,
              title: fold(textOf(row[nameOf(b, row)])).trim(),
              under: fold(('title' in b ? b.title : undefined) ?? '').trim(),
              held: 'source' in b && b.source !== undefined,
              row,
            },
          ],
    );
  });
  const byTitle = Map.groupBy(
    all.filter((s) => s.title.length > 2),
    (s) => s.title,
  );
  for (const [first, ...more] of byTitle.values()) {
    if (first === undefined) continue;
    for (const other of more) {
      if (other.block === first.block || (other.held && first.held)) continue;
      // The same name on two days is two things.
      const [a, b] = [momentOf(first.row['at'])?.day, momentOf(other.row['at'])?.day];
      if (typeof a === 'number' && typeof b === 'number' && a !== b) continue;
      const time = ['at', 'until'].find((k) => differs(first.row[k], other.row[k]));
      const key = time ?? ['end', 'price', 'cost', 'amount'].find((k) => differs(first.row[k], other.row[k]));
      if (key === undefined) continue;
      // January of the power and January of the water are two things.
      const apart = first.under !== '' && other.under !== '' && first.under !== other.under;
      if (time === undefined && apart) continue;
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
