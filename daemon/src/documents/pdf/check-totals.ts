import type { PDFAcroField, PDFDict, PDFDocument, PDFField, PDFObject } from '@cantoo/pdf-lib';
import {
  type Decimal,
  ZERO,
  add,
  compare,
  format,
  magnitude,
  multiply,
  negate,
  parse,
  toPlaces,
} from '../decimal.ts';
import { failed } from '../limits.ts';
import type { FieldValues } from './change.ts';
import type { Library } from './library.ts';

/**
 * The numbers of a filled form, looked at again (rule 18). Nothing here is shared with the code that wrote them but the
 * exact numbers: the scripts, the texts in the fields and the texts in their pictures are read in ways of its own. As two
 * readers of ours can share an error, each number is held against a third reading too, that of the programs for forms.
 */
type Argument = string | number | boolean | string[];
interface Call {
  name: string;
  args: Argument[];
}
const PIECE =
  /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|new\s+Array\s*\(|\)|\b(?:true|false)\b|-?\d+(?:\.\d+)?|[\s,[\]]|(.)/gs;
const quotedIn = (literal: string): string =>
  JSON.stringify(
    literal
      .slice(1, -1)
      .replace(/\\x([\da-f]{2})/gi, '\\u00$1')
      .replace(/\\(u[\da-f]{4}|.)/gis, (_, c: string) =>
        c.length === 5 ? String.fromCodePoint(Number.parseInt(c.slice(1), 16)) : c,
      ),
  );
/** One call of one function with plain values, as `AFNumber_Format(2, 0, 0, 0, "$", true);`. */
function callIn(script: string): Call | null {
  const m = /^\s*(AF\w+)\s*\((.*)\)\s*;?\s*$/s.exec(script);
  if (m === null) return null;
  const [, name = '', body = ''] = m;
  const list = body.replace(PIECE, (all, text: string | undefined, other: string | undefined) =>
    text !== undefined
      ? quotedIn(text)
      : other !== undefined
        ? '?'
        : all.startsWith('new')
          ? '['
          : all === ')'
            ? ']'
            : all,
  );
  try {
    return { name, args: JSON.parse(`[${list}]`) as Argument[] };
  } catch {
    return null;
  }
}

function scriptIn(l: Library, field: PDFField, key: string): string | null {
  const at = (d: PDFObject | undefined, name: string): PDFObject | undefined =>
    d instanceof l.PDFDict ? d.lookup(l.PDFName.of(name)) : undefined;
  const all = [field.acroField.dict, ...field.acroField.getWidgets().map((w) => w.dict)];
  // A viewer takes scripts from what the field stands under as well.
  for (let up = at(all[0], 'Parent'), n = 0; up instanceof l.PDFDict && n < 32; up = at(up, 'Parent'), n++)
    all.push(up);
  const action = all.map((d) => at(at(d, 'AA'), key)).find((a) => a !== undefined);
  const js = at(action, 'JS');
  if (js instanceof l.PDFString || js instanceof l.PDFHexString) return js.decodeText();
  return js instanceof l.PDFRawStream
    ? new TextDecoder('latin1').decode(l.decodePDFRawStream(js).decode())
    : null;
}

interface Seen {
  mark: '.' | ',';
  places: number;
  money: string;
  percent: boolean;
  /** Less than nothing is shown in red, and may have no sign. */
  red: boolean;
}
function seenAs(call: Call | null): Seen | null {
  const [places, style, less, , money] = call?.args ?? [];
  const percent = call?.name === 'AFPercent_Format';
  if (typeof places !== 'number' || (!percent && call?.name !== 'AFNumber_Format')) return null;
  return {
    ...{ places, percent, mark: style === 2 || style === 3 ? ',' : '.', red: !percent && less === 1 },
    money: !percent && typeof money === 'string' ? money : '',
  };
}

/** Reads a figure, with this sign before its fraction. Signs between thousands stand before full groups of three. */
function figure(text: string, mark: '.' | ','): Decimal | null {
  const plain = text
    .replace(/^\s*'(?=[-+])/, '')
    .replaceAll(/\p{L}+\.?|\p{Sc}|\s/gu, '')
    .replaceAll(/[\u2212\u2013]/g, '-');
  const isLess = /^\(.*\)$/.test(plain) || plain.includes('-');
  const [whole = '', part = '', ...more] = plain.replaceAll(/[-+()]/g, '').split(mark);
  if (more.length > 0 || !/^\d*$/.test(part) || whole + part === '') return null;
  if (!/^\d*$/.test(whole) && !/^[1-9]\d{0,2}(?:([.,'\u2019])\d{3})(?:\1\d{3})*$/.test(whole)) return null;
  const value = parse(`${whole.replaceAll(/\D/g, '') || '0'}.${part || '0'}`);
  return value !== null && isLess ? negate(value) : value;
}

/** The owner writes English: a comma right before three digits, and no other sign, stands between thousands. */
const IN_ENGLISH = /^\D*[1-9]\d{0,2},\d{3}\D*$/;

/** What the fields show, each picture, as a reader of pages sees it. */
type Pictures = ReadonlyMap<string, readonly string[]>;
/**
 * The text that the pictures of a field show, each one. A font of one byte a letter is read here. One that numbers its
 * letters in its own way is left to the reader of pages, whose code is no part of ours.
 */
function drawnIn(l: Library, pdf: PDFDocument, field: PDFField | undefined, seen: Pictures): string[] {
  return (field?.acroField.getWidgets() ?? []).map((w, i) => {
    const all = pdf.context.lookup(w.dict.get(l.PDFName.of('AP')));
    const picture = all instanceof l.PDFDict ? all.lookup(l.PDFName.of('N')) : undefined;
    let fonts: PDFObject | undefined = picture instanceof l.PDFStream ? picture.dict : undefined;
    for (const key of ['Resources', 'Font'])
      fonts = fonts instanceof l.PDFDict ? fonts.lookup(l.PDFName.of(key)) : undefined;
    const isWide =
      fonts instanceof l.PDFDict &&
      fonts.keys().some((key) => {
        const font = fonts.lookup(key);
        return font instanceof l.PDFDict && String(font.lookup(l.PDFName.of('Subtype'))) === '/Type0';
      });
    if (isWide) return seen.get(field?.getName() ?? '')?.[i] ?? '';
    const content =
      picture instanceof l.PDFRawStream
        ? Buffer.from(l.decodePDFRawStream(picture).decode())
        : picture instanceof l.PDFStream
          ? Buffer.from(picture.getContents())
          : Buffer.alloc(0);
    const pieces = [...content.toString('latin1').matchAll(/<([\da-f\s]*)>\s*Tj/gi)].map(
      ([, hex = '']) => hex,
    );
    return new TextDecoder('windows-1252').decode(Buffer.from(pieces.join('').replaceAll(/\s/g, ''), 'hex'));
  });
}

/** `a` is `b`, but for what the last of so many places leaves open. */
const isNear = (a: Decimal, b: Decimal, places: number, times = 1n): boolean =>
  compare(magnitude(add(a, negate(b))), { c: 5n * times, e: places + 1 }) <= 0;
const PLACES = 6;

/** Whether `held` is what the calculation gives. An average is proved by taking it as often as it was divided. */
function isRight(way: Argument | undefined, all: readonly Decimal[], held: Decimal): boolean {
  const sum = all.reduce(add, ZERO);
  const isOne = all.some((x) => isNear(held, x, PLACES));
  if (way === 'SUM') return isNear(held, sum, PLACES);
  if (way === 'PRD') return isNear(held, all.reduce(multiply), PLACES);
  // What is held is rounded, so the others are looked at with as many places.
  if (way === 'MIN') return isOne && all.every((x) => compare(held, toPlaces(x, PLACES)) <= 0);
  if (way === 'MAX') return isOne && all.every((x) => compare(held, toPlaces(x, PLACES)) >= 0);
  const count = BigInt(all.length);
  return way === 'AVG' && isNear(multiply(held, { c: count, e: 0 }), sum, PLACES, count);
}

/** What a field holds, or the one over it. Null: it is no text. */
function saidIn(l: Library, field: PDFField | undefined): string | null {
  if (!(field instanceof l.PDFTextField)) return null;
  for (let at: PDFAcroField | undefined = field.acroField; at !== undefined; at = at.getParent()) {
    const v = at.dict.lookup(l.PDFName.of('V'));
    if (v instanceof l.PDFString || v instanceof l.PDFHexString) return v.decodeText();
    if (v !== undefined && v !== l.PDFNull) return null;
  }
  return '';
}
const BARE = /^-?\d+(\.\d+)?$/;
/** The reading of `AFMakeNumber`, which the scripts of all programs for forms count with. */
const third = (text: string): number => Number.parseFloat(text.trim().replace(',', '.')) || 0;

/** What a text shows in this look, as a number. */
function shownIn(text: string, look: Seen): Decimal | null {
  const plain = text.replace(look.money.trim(), '').replace('%', '');
  const value = figure(plain, look.mark) ?? figure(plain, look.mark === '.' ? ',' : '.');
  return value !== null && text.includes('%') ? { c: value.c, e: value.e + 2 } : value;
}
/** Whether a text shows this number in its look, but for what its last place leaves open. */
function isShown(text: string, held: Decimal, look: Seen): boolean {
  const seen = shownIn(text, look);
  if (seen === null) return false;
  const [a, b] = look.red ? [magnitude(seen), magnitude(held)] : [seen, held];
  return isNear(a, b, look.places + (look.percent ? 2 : 0));
}

/**
 * The fields with the look of a number that were given one: each holds it as bare digits, which are the number that was
 * asked for, and shows it. Gives what they hold.
 */
export function numbersIn(
  l: Library,
  next: PDFDocument,
  given: FieldValues,
  seen: Pictures = new Map(),
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, asked] of Object.entries(given)) {
    const field = next.getForm().getField(name);
    const look = seenAs(callIn(scriptIn(l, field, 'F') ?? ''));
    if (look === null || typeof asked !== 'string') continue;
    const held = saidIn(l, field) ?? '';
    const plain = asked.replace(look.money.trim(), '').trim();
    const isNumber = /^[-(\u2212]?\s*\d[\d.,'\u2019\s]*\)?\s*%?$/.test(plain) && !/[.,]$/.test(plain);
    if (!BARE.test(held)) {
      if (held !== asked || (isNumber && figure(plain.replace('%', ''), look.mark) !== null))
        throw failed(`"${name}" does not hold its number as programs for forms do`);
      continue;
    }
    const bare = plain.replace('%', '');
    const mark = IN_ENGLISH.test(bare) ? '.' : look.mark;
    const wanted = figure(bare, mark) ?? figure(bare, mark === '.' ? ',' : '.');
    const number = plain.endsWith('%') && wanted !== null ? { c: wanted.c, e: wanted.e + 2 } : wanted;
    const value = parse(held);
    if (value === null || number === null || compare(value, number) !== 0 || third(held) !== Number(held))
      throw failed(`"${name}" holds ${held}, and that is not what was asked for`);
    if (!drawnIn(l, next, field, seen).every((drawn) => isShown(drawn, value, look)))
      throw failed(`"${name}" does not show ${held}`);
    out[name] = held;
  }
  return out;
}

/** What the answer says of the fields: those that were not worked out, and those that programs count otherwise. */
export interface Told {
  named?: readonly string[];
  apart?: readonly string[];
}
/**
 * The fields whose value has changed as the form works them out, with that value. Each one is proved from what the other
 * fields of the new file hold, and its picture shows that number in the look of the field. One that hangs on a change and
 * is neither right nor among `named`, of which the answer says that they were not worked out, ends the edit. `pictures`: what
 * the fields of the old file show, as a reader of pages sees it, and `seen` what those of the new one do.
 */
export function totalsIn(
  l: Library,
  old: PDFDocument,
  next: PDFDocument,
  given: FieldValues,
  { named = [], apart = [] }: Told,
  pictures: Pictures = new Map(),
  seen: Pictures = new Map(),
): Record<string, string> {
  const [was, now] = [old, next].map(
    (pdf) =>
      new Map(
        pdf
          .getForm()
          .getFields()
          .map((f) => [f.getName(), f]),
      ),
  ) as [Map<string, PDFField>, Map<string, PDFField>];
  const textOf = (f: PDFField | undefined): string => saidIn(l, f) ?? '';
  const isMoved = (name: string): boolean =>
    Object.hasOwn(given, name) || textOf(was.get(name)) !== textOf(now.get(name));
  const lookOf = (f: PDFField): Seen | null => seenAs(callIn(scriptIn(l, f, 'F') ?? ''));
  const valueOf = (name: string): Decimal | null => {
    const f = now.get(name);
    const said = saidIn(l, f)?.trim();
    if (f === undefined || said === undefined) return null;
    if (said === '') return ZERO;
    const look = lookOf(f);
    if ((look !== null || scriptIn(l, f, 'C') !== null) && BARE.test(said)) return parse(said);
    if (look?.percent === true && said.endsWith('%')) return shownIn(said, look);
    const text = said.replace(look?.money.trim() ?? '', '');
    const [point, comma] = [figure(text, '.'), figure(text, ',')];
    if (look !== null && point !== null && comma !== null) return look.mark === '.' ? point : comma;
    if (point === null || comma === null) return point ?? comma;
    return compare(point, comma) === 0 || IN_ENGLISH.test(text) ? point : null;
  };
  /** Whether each picture of the old file that shows a number shows this one. */
  const showsIt = (name: string, value: Decimal, look: Seen): boolean =>
    (pictures.get(name) ?? []).every((x) => !/\d/.test(x) || isShown(x.replaceAll(/\s/g, ''), value, look));
  const out: Record<string, string> = {};
  const co = next.getForm().acroForm.dict.lookup(l.PDFName.of('CO'));
  const order = new Set<PDFDict>();
  if (co instanceof l.PDFArray)
    for (let i = 0; i < co.size(); i++) {
      const d = co.lookup(i);
      if (d instanceof l.PDFDict) order.add(d);
    }
  for (const [name, field] of now) {
    if (!order.has(field.acroField.dict) || Object.hasOwn(given, name) || named.includes(name)) continue;
    const call = callIn(scriptIn(l, field, 'C') ?? '');
    const [way, of] = call?.name === 'AFSimple_Calculate' ? call.args : [];
    const wanted = typeof of === 'string' ? of.split(',').map((n) => n.trim()) : Array.isArray(of) ? of : [];
    const from = wanted.flatMap((n) => [...now.keys()].filter((x) => x === n || x.startsWith(`${n}.`)));
    if (from.some((n) => named.includes(n)))
      throw failed(`"${name}" hangs on what is old, and nothing says so`);
    if (!from.some(isMoved)) continue;
    const numbers = from.map(valueOf);
    for (const [i, n] of from.entries()) {
      const [value, f] = [numbers[i], now.get(n)];
      const look = f === undefined ? null : lookOf(f);
      if (value == null || f === undefined) continue;
      if (third(textOf(f)) !== Number(format(value)) && !apart.includes(n))
        throw failed(`programs for forms count "${n}" as another number, and nothing says so`);
      if (look !== null && !isMoved(n) && !showsIt(n, value, look))
        throw failed(`"${n}" shows another number than it holds, and nothing says so`);
    }
    const held = parse(textOf(field));
    if (numbers.includes(null) || held === null || !isRight(way, numbers as Decimal[], held))
      throw failed(`"${name}" is not what the form works out`);
    const isRedrawn =
      drawnIn(l, old, was.get(name), pictures).join('\n') !== drawnIn(l, next, field, seen).join('\n');
    const look = lookOf(field);
    if (!isMoved(name) && !isRedrawn) {
      if (look !== null && !showsIt(name, held, look))
        throw failed(`"${name}" still shows another number than it holds`);
      continue;
    }
    for (const drawn of drawnIn(l, next, field, seen)) {
      const seen = look === null ? parse(drawn) : null;
      if (look === null ? seen === null || !isNear(seen, held, PLACES) : !isShown(drawn, held, look))
        throw failed(`"${name}" shows "${drawn.slice(0, 40)}" for ${format(held)}`);
    }
    out[name] = textOf(field);
  }
  return out;
}
