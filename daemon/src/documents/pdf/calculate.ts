import type { PDFDocument, PDFField } from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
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
import { currencyOf } from '../formats.ts';
import { numberText } from '../numbers.ts';
import type { FieldValues } from './change.ts';
import type { Library } from './library.ts';
import { type Look, type Way, lookOf, mayReach, readsOf, scriptOf, simple } from './scripts.ts';

/** A field that a form works out from others, with the value that it has now. */
export interface WorkedOut {
  name: string;
  /** The bare number, as programs for forms hold it. */
  value: string;
  /** The value as its field shows it, and the one that stood there before. */
  shown: string;
  before: string;
  how: Way;
  count: number;
}
export interface Calculated {
  worked: WorkedOut[];
  /** Fields that hang on the change, or of which nobody can tell, and that are not worked out here, with the reason. */
  not: Map<string, string>;
  /** Fields that the form works out and that were given a value all the same. */
  set: string[];
  /** The form has scripts that may give a value to any other field. */
  mayReach: boolean;
}

function shownAs(value: Decimal, look: Look | undefined): string {
  if (look === undefined) return format(value);
  const { places, signs, isPercent, brackets, before, after } = look;
  const rounded = toPlaces(isPercent ? scaled(value, -2) : value, places);
  const [whole = '', part = ''] = format(magnitude(rounded)).split('.');
  const digits = `${whole.replaceAll(/\B(?=(?:\d{3})+$)/g, signs[0])}${places === 0 ? '' : `${signs[1]}${part.padEnd(places, '0')}`}`;
  const text = `${before}${digits}${after}${isPercent ? '%' : ''}`;
  if (compare(rounded, ZERO) >= 0) return text;
  return brackets ? `(${text})` : `-${text}`;
}

/** `5.-` is five francs and `1e3` may be a mark, so nobody can say for sure what they count. */
const UNSURE = /[.,]\s*[-\u2212\u2013]\)?$|\d[eE][+-]?\d/;
/** What a text that somebody has typed counts as: nothing in it is none. Null: nobody can say it. */
function numberIn(text: string, look: Look | null | undefined): Decimal | null {
  if (text.trim() === '') return ZERO;
  const n = UNSURE.test(text.trim()) ? null : numberText(text);
  if (n === null || n.percent === true) return null;
  const [point, comma] = [n.point, n.comma];
  const digits =
    point === null || comma === null || point === comma
      ? (point ?? comma)
      : look == null
        ? null
        : look.signs[1] === '.'
          ? point
          : comma;
  const value = digits === null ? null : parse(digits);
  // 19 in a field for a share is 1900 % to a program for forms, and 19 % to whoever has typed it.
  const isShare = look?.isPercent === true;
  return value !== null && isShare && compare(magnitude(value), { c: 1n, e: 0 }) > 0 ? null : value;
}
/** What a program for forms leaves in a field that it has worked out, whatever the look of the field is. */
const HELD = /^-?\d+(?:\.\d+)?$/;

/** What a field shows for the bare number that its form has worked out, where that is another text. */
export function seenFor(held: string, format: string | undefined): string | null {
  const look = lookOf(format);
  const value = HELD.test(held) ? parse(held) : null;
  const seen = look == null || value === null ? held : shownAs(value, look);
  return seen === held ? null : seen;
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

const quoted = (name: string): string => `"${short(name, 80)}"`;
const SCRIPT = 'A script of the form does that, and none is run here.';
const UNCALLED = 'The form does not say when it is worked out.';
const GONE = 'The form names a field for it that is not there.';
const LOOK = 'A script of the form says how it is shown, and none is run here.';
const ROOM = 'The new value has no room in it.';
const KIND = 'It is no field for a plain text.';

/** What the form works out from the fields that are filled now, in the order that it states. */
export function workOut(l: Library, pdf: PDFDocument, given: FieldValues): Calculated {
  const form = pdf.getForm();
  const fields = new Map(form.getFields().map((f) => [f.getName(), f]));
  const refs = form.acroForm.dict.lookup(l.PDFName.of('CO'));
  const order = refs instanceof l.PDFArray ? refs.asArray().map((_, i) => refs.lookup(i)) : [];
  const own = new Map([...fields].filter(([, f]) => scriptOf(l, f, 'C') !== undefined));
  const at = (f: PDFField): number => order.indexOf(f.acroField.dict);
  const isGiven = (name: string): boolean => Object.hasOwn(given, name);
  const inOrder = [...own]
    .filter(([, f]) => at(f) >= 0)
    .sort(([, a], [, b]) => at(a) - at(b))
    .map(([name]) => name);

  /** What each of them is worked out from. `from` is null where nobody can tell. */
  const calls = new Map(
    [...own].map(([name, f]) => {
      const script = scriptOf(l, f, 'C') ?? '';
      const call = simple(script);
      const groups = (call?.names ?? readsOf(script))?.map((n) =>
        [...fields.keys()].filter((x) => x === n || x.startsWith(`${n}.`)),
      );
      const isWhole = groups !== undefined && groups.length > 0 && groups.every((g) => g.length > 0);
      return [name, { way: call?.way, from: isWhole ? groups.flat() : null }] as const;
    }),
  );
  /** All that a change may reach, also where it is not worked out here. */
  const touched = new Set(Object.keys(given));
  for (let size = -1; size !== touched.size;) {
    size = touched.size;
    for (const [name, { from }] of calls)
      if (from === null || from.some((n) => touched.has(n))) touched.add(name);
  }

  const not = new Map<string, string>();
  const waiting = new Set(inOrder.filter((name) => touched.has(name) && !isGiven(name)));
  const now = new Map<string, Decimal>();
  const changed = new Set(Object.keys(given));
  const worked: WorkedOut[] = [];
  const lookAt = (f: PDFField): Look | null | undefined => lookOf(scriptOf(l, f, 'F'));
  const textIn = (name: string): string | null => {
    const f = fields.get(name);
    const value = isGiven(name) ? given[name] : f instanceof l.PDFTextField ? (f.getText() ?? '') : null;
    return typeof value === 'string' && f instanceof l.PDFTextField ? value : null;
  };
  const valueIn = (name: string): Decimal | null => {
    const done = now.get(name);
    const text = textIn(name);
    if (done !== undefined || text === null) return done ?? null;
    const typed = numberIn(text, lookAt(fields.get(name) as PDFField));
    if (!own.has(name) || !HELD.test(text.trim())) return typed;
    const held = parse(text.trim());
    if (!isGiven(name)) return held;
    // Given in place of the form's own value, it is typed now and held from then on. Both have to mean the same.
    return held !== null && typed !== null && compare(held, typed) === 0 ? held : null;
  };
  /** The currencies that stand in a field, in its look and in all that it is worked out from. */
  const moneyIn = (name: string, seen = new Set<string>()): Set<string> => {
    const f = fields.get(name);
    if (f === undefined || seen.has(name)) return new Set();
    seen.add(name);
    const look = lookAt(f);
    const own_ = [look?.before, look?.after].map((s) => currencyOf(s ?? '')).filter((c) => c !== null);
    const { unit } = numberText(textIn(name) ?? '') ?? {};
    const from = (calls.get(name)?.from ?? []).flatMap((n) => [...moneyIn(n, seen)]);
    return new Set([...own_, ...(unit === undefined ? [] : [unit]), ...from]);
  };

  for (const [name, { from }] of calls)
    if (!inOrder.includes(name) && !isGiven(name) && touched.has(name))
      not.set(name, from === null ? SCRIPT : UNCALLED);
  for (const name of inOrder) {
    if (!waiting.delete(name)) continue;
    const field = fields.get(name) as PDFField;
    const { way, from } = calls.get(name) ?? { from: null };
    if (from === null) {
      not.set(name, way === undefined ? SCRIPT : GONE);
      continue;
    }
    if (from.includes(name)) {
      not.set(name, 'It would count itself.');
      continue;
    }
    const open = from.find((n) => not.has(n) || waiting.has(n));
    if (open === undefined && !from.some((n) => changed.has(n))) continue;
    if (way === undefined) not.set(name, SCRIPT);
    else if (open !== undefined)
      not.set(
        name,
        not.has(open)
          ? `It hangs on ${quoted(open)}.`
          : `The form works it out before ${quoted(open)}, on which it hangs.`,
      );
    if (way === undefined || open !== undefined) continue;
    const numbers = from.map(valueIn);
    const unread = from[numbers.indexOf(null)];
    if (unread !== undefined) {
      not.set(name, `What stands in ${quoted(unread)} cannot be read as one number for sure.`);
      continue;
    }
    const money = [...moneyIn(name)];
    if (money.length > 1) {
      not.set(name, `It would put ${money.slice(0, 5).join(' and ')} together.`);
      continue;
    }
    const value = toPlaces(WAYS[way](numbers as Decimal[]), PLACES);
    const look = lookAt(field);
    const [text, shown] = [format(value), look === null ? '' : shownAs(value, look)];
    const most = field instanceof l.PDFTextField ? (field.getMaxLength() ?? Infinity) : 0;
    const why =
      !(field instanceof l.PDFTextField) || field.isRichFormatted()
        ? KIND
        : look === null
          ? LOOK
          : Math.max(text.length, shown.length) > most
            ? ROOM
            : null;
    if (why !== null) {
      not.set(name, why);
      continue;
    }
    const stood = textIn(name) ?? '';
    const was = stood === '' ? null : valueIn(name);
    now.set(name, value);
    if (was !== null && compare(was, value) === 0) continue;
    changed.add(name);
    const before = was === null ? stood : shownAs(was, look ?? undefined);
    worked.push({ name, value: text, shown, before, how: way, count: from.length });
  }
  const runs = inOrder.some((name) => {
    const script = scriptOf(l, own.get(name) as PDFField, 'C');
    return script == null || (simple(script) === null && readsOf(script) === null);
  });
  const moved = [...changed].flatMap((name) => fields.get(name) ?? []);
  return {
    ...{ worked, not, set: [...own.keys()].filter(isGiven) },
    mayReach: runs || mayReach(l, pdf, moved),
  };
}
