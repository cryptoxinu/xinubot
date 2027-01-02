import { short } from '../answer.ts';
import { isPlaceholder, isUnit } from '../asides.ts';
import { dateText } from '../dates.ts';
import { currencyOf } from '../formats.ts';
import type { Value } from '../grid.ts';
import type { Table } from '../tables.ts';
import { listed, plural } from '../telling.ts';
import type { Measure } from '../types.ts';
import { folded } from './conditions.ts';
import type { Field, Row } from './fields.ts';

const NAMED_CURRENCY =
  /(?:^|[^\p{L}])(?:curr(?:\.|enc(?:y|ies))?|ccy|w(?:ä|ae)hrung\p{L}*|whg|devises?|monedas?|moedas?|valut[ae]|waluta)(?=$|[^\p{L}])/iu;
const NAMED_UNIT =
  /^(?:units?|uom|u\/m|units? of measure(?:ment)?|measure(?:ment)? units?|einheit(?:en)?|mengeneinheit|unités?|unidad(?:es)?|unità|unidades?|eenheid|enhed|enhet|jednostka|单位|單位|単位)$/iu;
/** Columns that count things, so a currency beside them says nothing of them. */
export const QUANTITY =
  /^(?:qty|quantit\p{L}*|menge|anzahl|stück(?:zahl)?|cantidad|quantità|pieces?|pcs|units?(?: sold)?|count|number of .*|no\.? of .*|hours?|stunden|days|tage|weight|gewicht|age|year|jahr|score|rating)(?:\s*[[(].*)?$/iu;
/** Columns of money, so a measure beside them says nothing of them. */
const MONEY =
  /(?:price|cost|revenue|sales|turnover|salary|wage|fee|profit|income|expense|budget|paid|preis|kosten|umsatz|gehalt|gebühr|prix|coût|precio|costo|prezzo)/iu;
/** Sizes of clothes are written as measures are. */
const SIZES = new Set(['s', 'm', 'l']);
/** With more different words than this a column says no currency and no measure. */
const MOST = 60;

/** `Valuta` is the currency in some languages, and in the file of a bank the day on which it counts a movement. */
const isDay = (v: Value): boolean =>
  v.kind === 'date' || v.kind === 'datetime' || (v.kind === 'text' && dateText(v.text) !== null);

interface Says {
  table: Table;
  column: number;
  name: string;
  what: 'currency' | 'unit';
  /** Its name says so, and not only its words. */
  isNamed: boolean;
}

/** The columns of words that say what the numbers beside them count. */
function saying(t: Table): Says[] {
  return t.names.flatMap((name, i): Says[] => {
    const column = t.range.left + i;
    const own = { table: t, column, name };
    if (NAMED_CURRENCY.test(name)) return [{ ...own, what: 'currency', isNamed: true }];
    const isUnitNamed = NAMED_UNIT.test(name.trim());
    const asUnit: Says = { ...own, what: 'unit', isNamed: isUnitNamed };
    const seen = new Map<string, number>();
    let all = 0;
    for (const at of t.rows) {
      const text = t.grid.textOf(t.grid.findIn(at, column));
      if (text === null || text === '') continue;
      all++;
      const n = seen.get(text);
      if (n === undefined && seen.size === MOST) return isUnitNamed ? [asUnit] : [];
      seen.set(text, (n ?? 0) + 1);
    }
    const of = (is: (text: string) => boolean): { kinds: number; cells: number } => {
      const found = [...seen].filter(([text]) => is(text));
      return { kinds: found.length, cells: found.reduce((n, [, c]) => n + c, 0) };
    };
    const money = of((x) => currencyOf(x.trim()) !== null);
    // One code among a hundred words is a word. Under "Unit" one alone says what the prices count in.
    const isMoney = money.kinds > (isUnitNamed ? 0 : 1) && money.cells * 10 >= all;
    const asMoney: Says = { ...own, what: 'currency', isNamed: isUnitNamed };
    if (isUnitNamed) return !isMoney ? [asUnit] : money.cells === all ? [asMoney] : [asMoney, asUnit];
    if (isMoney) return [asMoney];
    const units = of((x) => isUnit(x) && !SIZES.has(x.trim().toLowerCase()));
    return units.kinds > 1 && units.cells * 10 >= all * 9 ? [asUnit] : [];
  });
}

export interface Counted {
  measures: readonly { m: Measure; field: Field | null }[];
  /** The rows of each group. */
  groups: readonly (readonly Row[])[];
  other: Table | null;
  /** The answer puts its groups in the order of a figure. */
  isRanked: boolean;
  table: Table;
}
/**
 * Whether the rows behind one figure count in one currency and one unit, by the columns beside it, those of a partner
 * row too. Only the rows that were kept are looked at.
 */
export function unitsBeside(o: Counted): { doubts: string[]; notes: string[] } {
  const [doubts, notes]: [string[], string[]] = [[], []];
  const figures = o.measures.flatMap(({ m, field }) =>
    field === null ||
    m.fn === 'count' ||
    m.fn === 'count_distinct' ||
    field.info.type === 'percent' ||
    field.part !== null
      ? []
      : [field],
  );
  if (figures.length === 0) return { doubts, notes };
  const columns = [...saying(o.table), ...(o.other === null ? [] : saying(o.other))];
  for (const c of columns) {
    const all = figures.filter((f) =>
      c.what === 'currency'
        ? !QUANTITY.test(f.info.name)
        : !MONEY.test(f.info.name) && currencyOf(f.info.unit ?? '') === null,
    );
    if (all.length === 0) continue;
    const isOwn = c.table === o.table;
    const across = new Set<string>();
    let isTold = false;
    for (const rows of o.groups) {
      const seen = new Map<string, string>();
      let bare = 0;
      for (const row of rows) {
        const at = isOwn ? row.at : row.other;
        if (at === null || !all.some((f) => f.value(row).kind === 'number')) continue;
        const cell = c.table.grid.findIn(at, c.column);
        if (c.what === 'currency' && isDay(c.table.grid.value(cell))) continue;
        const text = c.table.grid.shown(cell).trim();
        if (text === '' || isPlaceholder(text)) {
          bare++;
          continue;
        }
        const key = currencyOf(text) ?? folded(text);
        if (c.isNamed || currencyOf(text) !== null || isUnit(text)) seen.set(key, seen.get(key) ?? text);
      }
      for (const key of seen.keys()) across.add(key);
      if (isTold) continue;
      if (seen.size > 1) {
        const what = c.what === 'currency' ? 'currencies' : 'units';
        doubts.push(
          `"${c.name}" says ${listed([...seen.values()].map((v) => short(v, 30)))}: ${seen.size} ${what} are put together in one figure. Group by "${c.name}" or keep one of them.`,
        );
        isTold = true;
      } else if (c.isNamed && seen.size === 1 && bare > 0) {
        doubts.push(
          `${plural(bare, 'row')} of one figure ${bare === 1 ? 'has' : 'have'} nothing in "${c.name}", and the others count in ${[...seen.values()].join('')}. They were taken as the same.`,
        );
        isTold = true;
      }
    }
    if (isTold || across.size < 2) continue;
    const line = `The figures count in ${across.size} ${c.what === 'currency' ? 'currencies' : 'units'}, one for each group, by "${c.name}".`;
    if (o.isRanked) doubts.push(`${line} Their order compares the numbers alone.`);
    else notes.push(line);
  }
  return { doubts, notes };
}
