import type { PDFDict, PDFDocument, PDFField } from '@cantoo/pdf-lib';
import {
  type Decimal,
  ZERO,
  add,
  average,
  compare,
  format,
  magnitude,
  multiply,
  parse,
  scaled,
  toPlaces,
} from '../decimal.ts';
import { numberText } from '../numbers.ts';
import type { FieldValues } from './change.ts';
import type { Library } from './library.ts';

/** A field that a form works out from others, with the value that it has now. */
export interface WorkedOut {
  name: string;
  value: string;
  /** The value as its field shows it. */
  shown: string;
  how: Way;
  count: number;
}
export interface Calculated {
  worked: WorkedOut[];
  /** Fields that a script works out which nobody runs here, or which hang on such a field. */
  not: string[];
  /** Fields that the form works out and that were given a value all the same. */
  set: string[];
}
export type Way = 'SUM' | 'PRD' | 'AVG' | 'MIN' | 'MAX';

const TEXT = String.raw`"(?:[^"\\\n]|\\["'\\])*"|'(?:[^'\\\n]|\\["'\\])*'`;
const TEXTS = String.raw`\s*(?:${TEXT})\s*(?:,\s*(?:${TEXT})\s*)*`;
/** The one kind of script that the menus of a program for forms write. It is read here and never run. */
const SIMPLE = new RegExp(
  String.raw`^\s*AFSimple_Calculate\s*\(\s*["'](SUM|PRD|AVG|MIN|MAX)["']\s*,\s*(?:new\s+Array\s*\((${TEXTS})\)|\[(${TEXTS})\]|(${TEXT}))\s*\)\s*;?\s*$`,
);
const NUMBER = new RegExp(
  String.raw`^\s*AFNumber_Format\s*\(\s*(\d{1,2})\s*,\s*([0-4])\s*,\s*([0-3])\s*,\s*\d\s*,\s*(${TEXT})\s*,\s*(true|false)\s*\)\s*;?\s*$`,
);
const PERCENT = /^\s*AFPercent_Format\s*\(\s*(\d{1,2})\s*,\s*([0-4])\s*(?:,[^()]*)?\)\s*;?\s*$/;
const bare = (literal: string): string => literal.slice(1, -1).replaceAll(/\\(.)/g, '$1');

function simple(script: string): { way: Way; names: string[] } | null {
  const m = SIMPLE.exec(script);
  if (m === null) return null;
  const [, way, made, list, one] = m;
  const names =
    one === undefined
      ? ((made ?? list ?? '').match(new RegExp(TEXT, 'g')) ?? []).map(bare)
      : bare(one)
          .split(',')
          .map((n) => n.trim());
  return { way: way as Way, names };
}

/** The script of a field for one occasion: `C` to work it out, `F` to show it. Null: something else than one script. */
function scriptOf(l: Library, field: PDFField, key: 'C' | 'F'): string | null | undefined {
  const N = (name: string) => l.PDFName.of(name);
  const dicts: PDFDict[] = [field.acroField.dict, ...field.acroField.getWidgets().map((w) => w.dict)];
  for (const dict of dicts) {
    const all = dict.lookup(N('AA'));
    const action = all instanceof l.PDFDict ? all.lookup(N(key)) : undefined;
    if (action === undefined) continue;
    if (
      !(action instanceof l.PDFDict) ||
      action.has(N('Next')) ||
      String(action.lookup(N('S'))) !== '/JavaScript'
    )
      return null;
    const js = action.lookup(N('JS'));
    if (js instanceof l.PDFString || js instanceof l.PDFHexString) return js.decodeText();
    if (js instanceof l.PDFRawStream)
      return Buffer.from(l.decodePDFRawStream(js).decode()).toString('latin1');
    return null;
  }
  return undefined;
}

interface Look {
  places: number;
  /** The sign between thousands and the one before the fraction. */
  signs: readonly [string, '.' | ','];
  isPercent: boolean;
  brackets: boolean;
  before: string;
  after: string;
}
const SIGNS = [
  [',', '.'],
  ['', '.'],
  ['.', ','],
  ['', ','],
  ["'", '.'],
] as const;
function lookOf(script: string | null | undefined): Look | null {
  const number = NUMBER.exec(script ?? '');
  const m = number ?? PERCENT.exec(script ?? '');
  if (m === null) return null;
  const currency = number === null ? '' : bare(number[4] ?? '""');
  const isBefore = number?.[5] === 'true';
  return {
    places: Number(m[1]),
    signs: SIGNS[Number(m[2])] ?? SIGNS[1],
    isPercent: number === null,
    brackets: number !== null && Number(number[3]) >= 2,
    ...{ before: isBefore ? currency : '', after: isBefore ? '' : currency },
  };
}
function shownAs(value: Decimal, look: Look | null): string {
  if (look === null) return format(value);
  const { places, signs, isPercent, brackets, before, after } = look;
  const rounded = toPlaces(isPercent ? scaled(value, -2) : value, places);
  const [whole = '', part = ''] = format(magnitude(rounded)).split('.');
  const digits = `${whole.replaceAll(/\B(?=(?:\d{3})+$)/g, signs[0])}${places === 0 ? '' : `${signs[1]}${part.padEnd(places, '0')}`}`;
  const text = `${before}${digits}${after}${isPercent ? '%' : ''}`;
  if (compare(rounded, ZERO) >= 0) return text;
  return brackets ? `(${text})` : `-${text}`;
}

/** What a field counts as in a calculation: nothing in it is none. Null: nobody can say it. */
function numberIn(text: string, look: Look | null): Decimal | null {
  if (text.trim() === '') return ZERO;
  const n = numberText(text);
  if (n === null || n.percent === true) return null;
  const [point, comma] = [n.point, n.comma];
  const digits =
    point === null || comma === null || point === comma
      ? (point ?? comma)
      : look === null
        ? null
        : look.signs[1] === '.'
          ? point
          : comma;
  return digits === null ? null : parse(digits);
}

const WAYS: Record<Way, (all: readonly Decimal[]) => Decimal> = {
  SUM: (all) => all.reduce(add, ZERO),
  PRD: (all) => all.reduce(multiply, { c: 1n, e: 0 }),
  AVG: (all) => average(all.reduce(add, ZERO), all.length),
  MIN: (all) => all.reduce((a, b) => (compare(b, a) < 0 ? b : a)),
  MAX: (all) => all.reduce((a, b) => (compare(b, a) > 0 ? b : a)),
};
/** As many places as the programs for forms keep. */
const PLACES = 6;

/**
 * What the form works out from the fields that are filled now, in the order that it states. `pdf` may hold the old values
 * or the new ones: those in `given` count.
 */
export function workOut(l: Library, pdf: PDFDocument, given: FieldValues): Calculated {
  const form = pdf.getForm();
  const fields = new Map(form.getFields().map((f) => [f.getName(), f]));
  const refs = form.acroForm.dict.lookup(l.PDFName.of('CO'));
  const order = refs instanceof l.PDFArray ? refs.asArray().map((_, i) => refs.lookup(i)) : [];
  const own = [...fields].filter(([, f]) => scriptOf(l, f, 'C') !== undefined);
  const at = (f: PDFField): number => order.indexOf(f.acroField.dict);
  const inOrder = own.filter(([, f]) => at(f) >= 0).sort(([, a], [, b]) => at(a) - at(b));
  // A script that the form does not call by itself is run by nobody.
  const not = new Set(
    own.filter(([name, f]) => at(f) < 0 && !Object.hasOwn(given, name)).map(([name]) => name),
  );
  const waiting = new Set(inOrder.map(([name]) => name).filter((name) => !Object.hasOwn(given, name)));
  const now = new Map<string, string>();
  const changed = new Set(Object.keys(given));
  for (const [name, value] of Object.entries(given)) if (typeof value === 'string') now.set(name, value);
  const worked: WorkedOut[] = [];

  const valueIn = (name: string): Decimal | null => {
    const f = fields.get(name);
    if (!(f instanceof l.PDFTextField)) return null;
    return numberIn(now.get(name) ?? f.getText() ?? '', lookOf(scriptOf(l, f, 'F')));
  };
  for (const [name, field] of inOrder) {
    if (!waiting.delete(name)) continue;
    const script = simple(scriptOf(l, field, 'C') ?? '');
    const groups = script?.names.map((n) =>
      [...fields.keys()].filter((f) => f === n || f.startsWith(`${n}.`)),
    );
    const from = groups?.flat() ?? [];
    if (script === null || groups?.some((g) => g.length === 0) !== false) {
      not.add(name);
      continue;
    }
    if (from.some((n) => not.has(n) || waiting.has(n))) {
      not.add(name);
      continue;
    }
    if (!from.some((n) => changed.has(n))) continue;
    const numbers = from.map(valueIn);
    const value = numbers.includes(null) ? null : toPlaces(WAYS[script.way](numbers as Decimal[]), PLACES);
    const text = value === null ? '' : format(value);
    const isTaken =
      field instanceof l.PDFTextField &&
      !field.isRichFormatted() &&
      text.length <= (field.getMaxLength() ?? Infinity);
    if (value === null || !isTaken) {
      not.add(name);
      continue;
    }
    const was = valueIn(name);
    if (was !== null && (field.getText() ?? '') !== '' && compare(was, value) === 0) continue;
    changed.add(name);
    now.set(name, text);
    const shown = shownAs(value, lookOf(scriptOf(l, field, 'F')));
    worked.push({ name, value: text, shown, how: script.way, count: from.length });
  }
  return { worked, not: [...not], set: own.map(([name]) => name).filter((n) => Object.hasOwn(given, n)) };
}

/** Whether the older description of the form (XFA) works out fields that this one says nothing of. */
export function calculatesInXfa(l: Library, pdf: PDFDocument): boolean {
  const xfa = pdf.catalog.getAcroForm()?.dict.lookup(l.PDFName.of('XFA'));
  const parts = xfa instanceof l.PDFArray ? xfa.asArray().map((_, i) => xfa.lookup(i)) : [xfa];
  return parts.some(
    (x) =>
      x instanceof l.PDFRawStream &&
      /<calculate[\s>]|activity\s*=\s*["']calculate["']/.test(
        Buffer.from(l.decodePDFRawStream(x).decode()).toString('latin1'),
      ),
  );
}
