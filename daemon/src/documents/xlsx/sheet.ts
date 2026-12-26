import { cellDigits } from '../decimal.ts';
import { type Grid, HOLDS, checkPlace } from '../grid.ts';
import { broken, tooLarge } from '../limits.ts';
import type { Package } from '../package.ts';
import { parseRange, parseRef } from '../refs.ts';
import type { Kept } from '../types.ts';
import { Gathered } from '../xml.ts';
import { isMovable, moved } from './formula.ts';
import { type SheetFacts, own, unescaped } from './workbook.ts';

const isTrue = (v: string | undefined): boolean => v === '1' || v === 'true';
const MAX_MERGES = 100_000;
const KEEPS: Record<string, Kept | undefined> = {
  conditionalFormatting: 'conditional_formats',
  dataValidation: 'validations',
  sparklineGroup: 'sparklines',
  slicer: 'slicers',
};
/** A day as the format of ISO writes it, which some programs use. */
const MOMENT = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,3})\d*)?Z?)?$/;

interface Open {
  row: number;
  column: number;
  type: string;
  style: number;
  value: string;
  formula: string | null;
  shared: string | null;
  hasValue: boolean;
}

/** A cell as nearly every program writes it: place, style, kind, formula, value, and nothing else. */
const PLAIN =
  /<c r="([A-Z]{1,3}[1-9]\d{0,6})"(?: s="(\d{1,5})")?(?: t="([A-Za-z]+)")?>(?:<f>([^<&]*)<\/f>)?<v>([^<&]*)<\/v><\/c>/y;
/** The end of a row and the start of the next one, when it is shown and a cell follows. */
const NEXT_ROW = /<\/row><row r="([1-9]\d{0,6})"(?: (?!hidden=)[A-Za-z][\w:]*="[^"<&]*")*>(?=<c )/y;

/** Reads the cells of one sheet into its grid, and what else is on it. */
export async function readSheet(p: Package, part: string, grid: Grid): Promise<SheetFacts> {
  const facts: SheetFacts = { protected: false, keeps: new Set() };
  const strings = grid.shared.strings.length;
  /** The first cell of each formula that several cells share. */
  const shared = new Map<string, { row: number; column: number; text: string }>();
  const text = new Gathered();
  let [row, column] = [0, 0];
  let cell: Open | null = null;
  let [inside, phonetic] = ['', false];

  const begin = (ref: string | undefined, type = 'n', style = 0): Open => {
    const place = ref === undefined ? { row, column: column + 1 } : parseRef(ref);
    if (place?.row !== row) throw broken('a cell lies outside its row');
    column = place.column;
    checkPlace(row, column);
    return { row, column, type, style, value: '', formula: null, shared: null, hasValue: false };
  };
  const end = (c: Open): void => {
    const formula = formulaOf(c);
    const at = store(c, formula !== null);
    if (at === null || formula === null) return;
    grid.formulas.set(at, formula);
    if (c.shared !== null && c.formula === '' && !isMovable(formula)) grid.unchecked.add(at);
  };
  const formulaOf = (c: Open): string | null => {
    if (c.shared === null) return c.formula;
    if (c.formula !== null && c.formula !== '') {
      shared.set(c.shared, { row: c.row, column: c.column, text: c.formula });
      return c.formula;
    }
    const first = shared.get(c.shared);
    return first === undefined ? '' : moved(first.text, c.row - first.row, c.column - first.column);
  };
  /** Null for a cell that has only a format. */
  const store = (c: Open, isFormula: boolean): number | null => {
    const add = (holds: Parameters<Grid['add']>[2], value: string | number): number =>
      grid.add(c.row, c.column, holds, value, c.style);
    switch (c.type) {
      case 's': {
        const i = Number(c.value);
        if (c.value === '') return isFormula ? add(HOLDS.nothing, '') : null;
        if (!Number.isInteger(i) || i < 0 || i >= strings)
          throw broken('a cell names a text that is not there');
        return add(HOLDS.shared, i);
      }
      case 'str':
      case 'inlineStr':
        if (!c.hasValue && isFormula) return add(HOLDS.nothing, '');
        return c.value === '' && !isFormula ? null : add(HOLDS.text, own(unescaped(c.value)));
      case 'b':
        return c.hasValue
          ? add(HOLDS.bool, isTrue(c.value) ? '1' : '0')
          : isFormula
            ? add(HOLDS.nothing, '')
            : null;
      case 'e':
        return add(HOLDS.error, c.value);
      case 'd': {
        const m = MOMENT.exec(c.value);
        if (m === null) return add(HOLDS.error, 'not a date');
        const fraction = m[3] === undefined ? '' : `.${m[3].padEnd(3, '0')}`;
        const time =
          m[2] === undefined || (m[2] === '00:00:00' && fraction === '') ? '' : `T${m[2]}${fraction}`;
        return add(HOLDS.moment, `${m[1]}${time}`);
      }
      default: {
        const digits = c.value.trim();
        if (digits === '') return isFormula ? add(HOLDS.nothing, '') : null;
        return cellDigits(digits) === undefined
          ? add(HOLDS.error, 'not a number')
          : add(HOLDS.number, own(digits));
      }
    }
  };

  const whole = (t: string): string => {
    text.add(t);
    return own(text.take());
  };
  const nextRow = (n: number): void => {
    row = n;
    column = 0;
    if (!Number.isInteger(row)) throw broken('a row has no sound number');
    checkPlace(row, 1);
  };
  await p.xml(part, {
    whole: {
      path: ['worksheet', 'sheetData', 'row'],
      start: '<c r="',
      pattern: PLAIN,
      take: ([, ref, style, type, formula, value = '']) => {
        const c = begin(ref, type, Number(style ?? 0));
        if (formula !== undefined) c.formula = whole(formula);
        c.value = whole(value);
        c.hasValue = true;
        end(c);
      },
      step: NEXT_ROW,
      stepped: ([, r]) => nextRow(Number(r)),
    },
    open: (tag, a) => {
      switch (tag) {
        case 'c':
          cell = begin(a['r'], a['t'], Number(a['s'] ?? 0));
          return;
        case 'v':
          inside = 'v';
          return;
        case 't':
          if (cell !== null) inside = 't';
          return;
        case 'rPh':
          phonetic = true;
          return;
        case 'f':
          if (cell === null) return;
          inside = 'f';
          cell.formula = '';
          if (a['t'] === 'shared') cell.shared = a['si'] ?? '';
          return;
        case 'row':
          nextRow(a['r'] === undefined ? row + 1 : Number(a['r']));
          if (isTrue(a['hidden'])) grid.hiddenRows.add(row);
          return;
        case 'sheetFormatPr':
          grid.hidesRows = isTrue(a['zeroHeight']);
          return;
        case 'col': {
          const [left, right] = [Number(a['min']), Number(a['max'])];
          if (isTrue(a['hidden']) && left >= 1 && right >= left)
            grid.hiddenColumns.push({ top: 1, bottom: 1, left, right: Math.min(right, 16_384) });
          return;
        }
        case 'mergeCell': {
          const range = parseRange(a['ref'] ?? '');
          if (range === null) throw broken('a merged range has no sound place');
          if (grid.merges.push(range) > MAX_MERGES)
            throw tooLarge('the sheet has more than 100,000 merged ranges');
          return;
        }
        case 'sheetProtection':
          facts.protected = isTrue(a['sheet']);
          return;
        case 'hyperlink':
          facts.hasLinks = true;
          return;
        default: {
          const kept = KEEPS[tag];
          if (kept !== undefined) facts.keeps.add(kept);
        }
      }
    },
    text: (t) => {
      if (cell !== null && inside !== '' && !phonetic) text.add(t);
    },
    close: (tag) => {
      if (tag === 'rPh') phonetic = false;
      if (cell === null) return;
      if (tag === 'v' || tag === 't') {
        cell.value += text.take();
        cell.hasValue = true;
        inside = '';
      } else if (tag === 'f') {
        cell.formula = text.take();
        inside = '';
      } else if (tag === 'c') {
        end(cell);
        cell = null;
      }
    },
  });
  return facts;
}
