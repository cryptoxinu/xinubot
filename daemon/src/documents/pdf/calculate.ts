import type { PDFDocument, PDFField } from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
import { type Decimal, ZERO, add, average, compare, format, multiply, toPlaces } from '../decimal.ts';
import { currencyOf } from '../formats.ts';
import { numberText } from '../numbers.ts';
import type { FieldValues } from './change.ts';
import type { Library } from './library.ts';
import { countedAs, heldIn, isDoubtful, showsOther, shownAs, typedIn } from './held.ts';
import {
  type Look,
  type Way,
  lookOf,
  mayReach,
  readsOf,
  scriptOf,
  simple,
  textIn as textOf,
} from './scripts.ts';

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
  /** Fields from which something was worked out, and which programs for PDF count as another number. */
  apart: string[];
  /** The form has scripts that may give a value to any other field. */
  mayReach: boolean;
}
/** What the pictures of a field show, by its name. */
export type Pictures = ReadonlyMap<string, readonly string[]>;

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

/** What the form works out from the fields that are filled now, in the order that it states. `pictures`: before that. */
export function workOut(
  l: Library,
  pdf: PDFDocument,
  given: FieldValues,
  pictures: Pictures = new Map(),
): Calculated {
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
  const apart = new Set<string>();
  const lookAt = (f: PDFField): Look | null | undefined => lookOf(scriptOf(l, f, 'F'));
  const textIn = (name: string): string | null => {
    const f = fields.get(name);
    const value = isGiven(name) ? given[name] : f instanceof l.PDFTextField ? textOf(l, f) : null;
    return typeof value === 'string' && f instanceof l.PDFTextField ? value : null;
  };
  /** What a field holds, whatever it shows. */
  const heldBy = (name: string): Decimal | null => {
    const text = textIn(name);
    if (text === null) return null;
    const look = lookAt(fields.get(name) as PDFField);
    // Given just now it is typed, and what can mean two numbers was refused.
    return isGiven(name) || (look == null && !own.has(name))
      ? typedIn(text, look, isGiven(name))
      : (heldIn(text) ?? typedIn(text, look));
  };
  /** Written by this edit as a program for forms would do it. */
  const isBare = (name: string): boolean =>
    now.has(name) || (isGiven(name) && lookAt(fields.get(name) as PDFField) != null);
  const isOther = (name: string): boolean => {
    const seen = isGiven(name) ? [] : (pictures.get(name) ?? []);
    const [value, look] = [heldBy(name), lookAt(fields.get(name) as PDFField)];
    // What is given now for a share has its sign, or is less than all; anything else was refused.
    if (value === null) return false;
    const isUnsure = !isGiven(name) && isDoubtful(value, look) && !seen.some((p) => p.includes('%'));
    return isUnsure || showsOther(seen, value, look);
  };
  const valueIn = (name: string): Decimal | null =>
    now.get(name) ?? (fields.has(name) && !isOther(name) ? heldBy(name) : null);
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
      not.set(
        name,
        heldBy(unread) === null
          ? `What stands in ${quoted(unread)} cannot be read as one number for sure.`
          : `${quoted(unread)} shows another number than the one that it holds, or none that is sure.`,
      );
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
    const [was, isDrawnOtherwise] = [stood === '' ? null : heldBy(name), isOther(name)];
    now.set(name, value);
    for (const [i, n] of from.entries())
      if (!isBare(n) && countedAs(textIn(n) ?? '') !== Number(format(numbers[i] ?? ZERO))) apart.add(n);
    if (was !== null && compare(was, value) === 0 && !isDrawnOtherwise) continue;
    changed.add(name);
    const drawn = pictures.get(name)?.join(' ').trim();
    const before = isDrawnOtherwise
      ? (drawn ?? stood)
      : was === null
        ? stood
        : shownAs(was, look ?? undefined);
    worked.push({ name, value: text, shown, before, how: way, count: from.length });
  }
  const runs = inOrder.some((name) => {
    const script = scriptOf(l, own.get(name) as PDFField, 'C');
    return script == null || (simple(script) === null && readsOf(script) === null);
  });
  const reached = [...touched].flatMap((name) => fields.get(name) ?? []);
  return {
    ...{ worked, not, set: [...own.keys()].filter(isGiven), apart: [...apart] },
    mayReach: runs || mayReach(l, pdf, reached),
  };
}
