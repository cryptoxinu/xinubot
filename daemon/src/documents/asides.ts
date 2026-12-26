import { dateText } from './dates.ts';
import { currencyOf } from './formats.ts';
import type { Grid, Value } from './grid.ts';
import { numberText } from './numbers.ts';
import type { Range } from './refs.ts';

export type Look = 'none' | 'word' | 'value';
/** A word can stand in a header. A text that is a number or a day, as in a CSV, cannot. */
export const lookOf = (v: Value): Look =>
  v.kind === 'empty'
    ? 'none'
    : v.kind !== 'text' || numberText(v.text) !== null || dateText(v.text) !== null
      ? 'value'
      : 'word';

/** Measures of trade and science in the short form in which they stand in a table. */
const UNITS = new Set(
  (
    'g kg mg t lb lbs oz ml cl l hl gal m km cm mm mi ft yd in m² m2 m³ m3 km² km2 ha s sec min h hr hrs hours days ' +
    'd kwh mwh gwh wh w kw mw gw kj mj °c °f k pa bar v a hz khz mhz ghz kb mb gb tb % ‰ pp pcs pc pce ea each unit ' +
    'units piece pieces box boxes pack packs pair pairs dozen stk st stück stuck karton paar pièce pièces pza ud uds ' +
    'tonne tonnes ton tons litre litres liter liters metre metres meter meters gram grams kilogram kilograms'
  ).split(' '),
);
/** Whether a text is a measure or a currency and nothing else, also in brackets. */
export function isUnit(text: string): boolean {
  const own = text
    .trim()
    .replace(/^[[(](.*)[)\]]$/, '$1')
    .trim();
  return currencyOf(own) !== null || UNITS.has(own.toLowerCase());
}
/** What stands in a cell in place of a value that is not there. */
const BLANKS =
  /^(?:[-–—.?…*/x]+|n\.?\s?[/.]?\s?[adkv]\.?|k\.?\s?a\.?|nan|null|none|nil|tbd|tba|tbc|unknown|missing|pending|open|offen|unbekannt|keine angabe|fehlt|inconnu|desconocido|s\.?\/?d\.?|#n\/a)$/iu;
export const isPlaceholder = (text: string): boolean => BLANKS.test(text.trim());

/** Remarks begin so, and hardly a name does. */
const REMARK =
  /^(?:[*†‡¹²³]|\(\d\)|(?:sources?|notes?|quellen?|hinweise?|anmerkung(?:en)?|stand|fuentes?|nota|notas|fonti?|fontes?|remarques?|as of|generated|created|printed|exported|updated|erstellt|gedruckt|exportiert|copyright|©|disclaimer|page|seite)\b\s*(?:[:.\d]|on|am|by|from|vom|von|of|le|el|il)|(?:page|seite)\s+\d)/iu;
/** A sentence, or too long for a name. */
const isRemark = (text: string): boolean => {
  const t = text.trim();
  return REMARK.test(t) || t.length > 80 || (t.split(/\s+/).length >= 5 && /[.!]$/.test(t));
};

/** What a bank calls the balance that it writes before the first movement or behind the last one. */
const BALANCE =
  /^(?:(?:anfangs|end|schluss|abschluss)saldo|saldovortrag|(?:(?:alter|neuer|letzter|aktueller)\s)?kontostand|(?:opening|closing|beginning|ending)\sbalance|balance\s(?:brought|carried)\sforward)(?:\s(?:vom|am|per|on|as of)\s[\d./-]+)?:?$/iu;

/** What a row can be when it is no record. */
export type AsideKind = 'units' | 'names' | 'remark' | 'heading' | 'line' | 'balance';
export interface Asides {
  /** Surely no records. */
  out: Map<AsideKind, number[]>;
  /** Rows that can be records. `isOut`: it is more likely that they are none. */
  unsure: { kind: AsideKind; rows: number[]; isOut: boolean }[];
}

/**
 * Rows among those of a table that are no records: units below the names, the names once more, a remark below, a line
 * of dashes, a heading over a part. `rows`: their places in the grid.
 */
export function asidesOf(grid: Grid, range: Range, headerRows: number, rows: readonly number[]): Asides {
  const out: Asides['out'] = new Map();
  const unsure: Asides['unsure'] = [];
  const put = (kind: AsideKind, at: number): void => {
    out.set(kind, [...(out.get(kind) ?? []), at]);
  };
  const width = range.right - range.left + 1;
  const cellsOf = (at: number): number[] => {
    const [from, to] = grid.bounds(at);
    const cells: number[] = [];
    for (let cell = from; cell < to; cell++) {
      const column = grid.columnOf(cell);
      if (column >= range.left && column <= range.right && grid.value(cell).kind !== 'empty')
        cells.push(cell);
    }
    return cells;
  };
  const head = headerRows === 0 ? -1 : grid.placeOf(range.top + headerRows - 1);
  const heads = head < 0 ? [] : cellsOf(head);
  const headTexts = heads.map((cell) => grid.shown(cell).trim().toLowerCase());
  const firstHead = heads[0] === undefined ? 0 : grid.columnOf(heads[0]);

  const left: number[] = [];
  /** `at`: the place of the row. `only`: the number of its one cell, by which the grid knows its formula. */
  const single: { at: number; only: number; k: number; text: string; column: number }[] = [];
  let wide = 0;
  rows.forEach((at) => {
    const [from, to] = grid.bounds(at);
    const cells = to - from;
    // The names once more, as at the top of each printed page.
    if (headTexts.length > 1 && cells >= headTexts.length) {
      const first = grid.textOf(grid.findIn(at, firstHead));
      if (first !== null && first.trim().toLowerCase() === headTexts[0]) {
        const own = cellsOf(at);
        if (
          own.length === heads.length &&
          own.every(
            (c, k) =>
              grid.columnOf(c) === grid.columnOf(heads[k] ?? 0) &&
              grid.shown(c).trim().toLowerCase() === headTexts[k],
          )
        )
          return put('names', at);
      }
    }
    if (width > 1 && cells <= 2) {
      const own = cellsOf(at);
      const [only] = own;
      const text = only === undefined ? null : grid.textOf(only);
      if (own.length === 1 && only !== undefined && text !== null)
        single.push({ at, only, k: left.length, text, column: grid.columnOf(only) });
    }
    if (cells * 2 > width) wide++;
    const start = grid.textOf(from);
    if (
      start !== null &&
      /^[-=_–—\s]{3,}$/.test(start) &&
      cellsOf(at).every((c) => /^[-=_–—\s]+$/.test(grid.shown(c)))
    )
      return put('line', at);
    left.push(at);
  });

  unitsOf(left);
  balancesOf(left);
  /** Units or a second row of names stand right below the names. */
  function unitsOf(all: readonly number[]): void {
    const [first, second] = all;
    if (first === undefined || second === undefined || headerRows === 0) return;
    const cells = cellsOf(first);
    const texts = cells.map((c) => grid.textOf(c));
    if (
      cells.length === 0 ||
      texts.some((x) => x === null || lookOf(grid.value(cells[texts.indexOf(x)] ?? -1)) !== 'word')
    )
      return;
    const words = texts.map((x) => (x ?? '').trim());
    const units = words.filter(isUnit).length;
    // Over values, in at least one column. Else words stand over words, as in any list.
    const over = cells.filter((c, k) => {
      if (isPlaceholder(words[k] ?? '')) return false;
      let [seen, values] = [0, 0];
      for (const at of all.slice(1, 6)) {
        const look = lookOf(grid.value(grid.findIn(at, grid.columnOf(c))));
        if (look !== 'none') seen++;
        if (look === 'value') values++;
      }
      return seen > 0 && values === seen;
    });
    if (over.length === 0) return;
    if (units > 0 && words.every((w) => isUnit(w) || isPlaceholder(w))) put('units', first);
    else unsure.push({ kind: 'names', rows: [first], isOut: false });
  }

  /** One balance or two at the edges of a list of movements. Where more rows name one, the list is one of balances. */
  function balancesOf(all: readonly number[]): void {
    if (headerRows === 0 || width < 3) return;
    const isBalance = (at: number): boolean => {
      const cells = cellsOf(at);
      return (
        cells.some((c) => BALANCE.test(grid.textOf(c)?.trim() ?? '')) &&
        cells.some((c) => lookOf(grid.value(c)) === 'value')
      );
    };
    const found = [...new Set([...all.slice(0, 2), ...all.slice(-2)])].filter(isBalance);
    // The other rows are looked at only when there is one, for a table can have a million.
    if (found.length === 0 || found.length > 2 || found.length * 2 > all.length) return;
    if (all.slice(2, -2).some(isBalance)) return;
    for (const at of found) put('balance', at);
  }

  // Whatever stands alone in its row below the last record is a remark, in the middle a heading.
  const isFull = wide * 2 > rows.length;
  const open = single.filter((s) => !(out.get('units') ?? []).includes(s.at));
  let end = left.length - 1;
  const maybeRemarks: number[] = [];
  for (let k = open.length - 1; k >= 0 && open[k]?.k === end; k--, end--) {
    const s = open.pop();
    if (s === undefined) break;
    if (isRemark(s.text)) put('remark', s.at);
    else if (isFull && (width > 2 || s.text.trim().split(/\s+/).length > 2)) maybeRemarks.push(s.at);
  }
  if (maybeRemarks.length > 0) unsure.push({ kind: 'remark', rows: maybeRemarks.reverse(), isOut: true });
  const isOverPart = (s: (typeof open)[number]): boolean => {
    const next = grid.merges.find((m) => m.top === grid.rowNumber(s.at) && m.left === s.column);
    return next !== undefined && (next.right - next.left + 1) * 2 > width;
  };
  const merged = open.filter(isOverPart);
  for (const s of merged) put('heading', s.at);
  const rest = open.filter(
    (s) => !merged.includes(s) && s.column === range.left && !grid.formulas.has(s.only),
  );
  // With two columns a name without a number is a gap as well as a heading.
  const isHeaded = width > 2 ? wide >= rest.length : rest.length > 1 && rest[0]?.k === 0;
  if (rest.length > 0 && isHeaded) unsure.push({ kind: 'heading', rows: rest.map((s) => s.at), isOut: true });
  return { out, unsure };
}
