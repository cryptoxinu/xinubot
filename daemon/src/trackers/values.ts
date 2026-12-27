import type { Json, JsonObject } from '@xinu/proto';
import { dateText } from '../documents/dates.ts';
import { compare, format, parse, scaled } from '../documents/decimal.ts';
import { currencyOf } from '../documents/formats.ts';
import { numberText } from '../documents/numbers.ts';
import { folded } from '../documents/query/conditions.ts';
import type { CellValue } from '../documents/types.ts';
import { type FieldDef, textOf } from './types.ts';

export { folded } from '../documents/query/conditions.ts';
export const MAX_TEXT = 10_000;
const MAX_URL = 2_048;

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOnly = (v: JsonObject, keys: readonly string[]): boolean =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Whether the calendar has this day. */
export function isDay(text: string): boolean {
  const m = DAY.exec(text);
  if (m === null) return false;
  const at = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(text) && Number(m[1]) >= 1000;
}
const LOCAL = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
const isLocal = (text: string): boolean => isDay(LOCAL.exec(text)?.[1] ?? '');

export function isZone(zone: string): boolean {
  // A distance such as `+02:00` is no zone: it says nothing of the summer.
  if (!/^[A-Za-z]/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
export const isCurrency = (code: string): boolean => CURRENCIES.has(code);
/** The digits behind the point of a currency: 2 for the euro, 0 for the yen. */
export const digitsOf = (currency: string): number =>
  new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;

/** The address as it is kept. Null for what is none, and for one that carries a name or a password. */
export function addressOf(text: string): string | null {
  const t = text.trim();
  if (t.length > MAX_URL || !/^https?:\/\//i.test(t)) return null;
  try {
    const url = new URL(t);
    return url.username === '' && url.password === '' && url.hostname !== '' ? url.href : null;
  } catch {
    return null;
  }
}

/** The value as it is kept, or why it is none of this field. The words never repeat it. */
export type Checked = { value: Json } | { wrong: string };
const wrong = (what: string): Checked => ({ wrong: what });

/** A value against the type of its field. Whether a person is there, only the store knows. */
export function checked(f: FieldDef, v: Json): Checked {
  switch (f.type) {
    case 'text':
      if (typeof v !== 'string') return wrong('is a text');
      if (v.length > MAX_TEXT) return wrong(`is a text of at most ${MAX_TEXT} characters`);
      // A text of blanks says nothing, and nothing is what an empty field holds.
      return { value: v.trim() === '' ? null : v };
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? { value: v } : wrong('is a number');
    case 'date':
      return typeof v === 'string' && isDay(v) ? { value: v } : wrong('is a day such as 2027-03-12');
    case 'datetime': {
      const is =
        isObject(v) &&
        hasOnly(v, ['local', 'timeZone']) &&
        typeof v['local'] === 'string' &&
        isLocal(v['local']) &&
        typeof v['timeZone'] === 'string' &&
        isZone(v['timeZone']);
      return is ? { value: v } : wrong('is {local: "2027-03-12T09:30", timeZone: "Europe/Lisbon"}');
    }
    case 'select': {
      if (typeof v !== 'string') return wrong('is one of its options');
      const option = f.options?.find((o) => folded(o) === folded(v));
      return option === undefined ? wrong('is one of its options') : { value: option };
    }
    case 'money': {
      const is =
        isObject(v) &&
        hasOnly(v, ['minor', 'currency']) &&
        Number.isSafeInteger(v['minor']) &&
        typeof v['currency'] === 'string' &&
        isCurrency(v['currency']);
      return is ? { value: v } : wrong('is {minor: 24000, currency: "EUR"}, in the smallest unit');
    }
    case 'person':
      return typeof v === 'string' && /^ent_[0-9A-HJKMNP-TV-Z]{26}$/.test(v)
        ? { value: v }
        : wrong('is the id of a person');
    case 'url': {
      const url = typeof v === 'string' ? addressOf(v) : null;
      return url === null ? wrong('is an address that begins with https://') : { value: url };
    }
  }
}

const decimalOf = (digits: string): string | null => {
  const d = parse(digits);
  return d === null ? null : format(d);
};
/** A number of the machine only when it holds each digit of the file. */
function exactNumber(digits: string): number | null {
  const [own, n] = [parse(digits), Number(digits)];
  const back = parse(String(n));
  return own !== null && back !== null && Number.isFinite(n) && compare(own, back) === 0 ? n : null;
}
function moneyOf(digits: string, unit: string | undefined): Json | null {
  const currency = currencyOf(unit ?? '') ?? '';
  if (!isCurrency(currency)) return null;
  const d = parse(digits);
  const minor =
    d === null ? null : exactNumber(format({ c: d.c * 10n ** BigInt(digitsOf(currency)), e: d.e }));
  return minor !== null && Number.isSafeInteger(minor) ? { minor, currency } : null;
}

/** What one cell of a file holds, as its reader understood it. */
export interface FileCell {
  value: CellValue;
  /** As the app that made the file shows it. */
  shown: string;
  /** What the number counts, as its format or its text says. */
  unit?: string;
}
/**
 * The value that a cell gives to a field, null for an empty one, and undefined for what is no value of its type. Nothing is
 * completed: a day without a year, an amount without a currency and a time without a zone are none.
 */
export function fromCell(f: FieldDef, cell: FileCell): Json | undefined {
  const { value, unit } = cell;
  if (value === null || (typeof value === 'string' && value.trim() === '')) return null;
  const digits = typeof value === 'object' && 'n' in value ? value.n : null;
  const given = (v: Json | null | undefined): Json | undefined => {
    if (v === null || v === undefined) return undefined;
    const c = checked(f, v);
    return 'value' in c ? c.value : undefined;
  };
  const text = typeof value === 'string' ? value.trim() : cell.shown.trim();
  switch (f.type) {
    case 'text':
    case 'select':
    case 'url':
    case 'person':
      return given(text);
    case 'number': {
      // "25 %" is 25 to one reader and 0.25 to the next.
      if (digits !== null) return unit === '%' ? undefined : given(exactNumber(digits));
      const n = typeof value === 'string' ? sureNumber(value) : null;
      return n === null || n.unit !== undefined ? undefined : given(exactNumber(n.digits));
    }
    case 'money': {
      if (digits !== null) return given(moneyOf(digits, unit));
      const n = typeof value === 'string' ? sureNumber(value) : null;
      return n === null ? undefined : given(moneyOf(n.digits, n.unit ?? unit));
    }
    case 'date': {
      if (typeof value === 'object' && 'date' in value) return given(value.date);
      const said = typeof value === 'string' ? dateText(value) : null;
      const days = new Set(Object.values(said?.days ?? {}));
      return said === null || days.size !== 1 || said.isShort === true || said.time !== ''
        ? undefined
        : given([...days][0]);
    }
    // No cell says in which zone it is.
    case 'datetime':
      return undefined;
  }
}
/**
 * What a cell has to hold for `fromCell` to read this very value out of it. Undefined where no cell of its kind does, as for
 * a moment in its zone or a person, and for a text that would become a formula.
 */
export function toCell(
  f: FieldDef,
  value: Json | null,
  { unit, isText }: { unit?: string; isText: boolean },
): CellValue | undefined {
  if (value === null) return null;
  const holds = (v: CellValue): boolean =>
    same(
      fromCell(f, {
        ...{ value: v, shown: typeof v === 'string' ? v : '' },
        ...(unit === undefined ? {} : { unit }),
      }),
      value,
    );
  return cellsOf(f, value, isText).find(holds);
}
function cellsOf(f: FieldDef, value: Json, isText: boolean): CellValue[] {
  if (typeof value === 'string') {
    if (f.type === 'date') return isText ? [value, { date: value }] : [{ date: value }];
    return f.type === 'person' || value.startsWith('=') ? [] : [value];
  }
  if (typeof value === 'number') {
    const n = decimalOf(String(value));
    return f.type !== 'number' || n === null ? [] : [{ n }];
  }
  if (f.type !== 'money' || !isObject(value)) return [];
  const { minor, currency } = value as { minor: number; currency: string };
  // A number where the sheet says what it counts, and else a text that says it.
  const said = amountText(BigInt(minor), currency);
  const n = decimalOf(said.slice(0, -currency.length).trim());
  return n === null || isText ? [said] : [{ n }, said];
}
/** A number that can be read in one way only. */
function sureNumber(text: string): { digits: string; unit?: string } | null {
  const n = numberText(text);
  if (n === null || n.percent === true || n.zeros === true || n.long === true) return null;
  const all = new Set([n.point, n.comma].flatMap((d) => (d === null ? [] : [decimalOf(d) ?? d])));
  const [digits] = all;
  return all.size !== 1 || digits === undefined
    ? null
    : { digits, ...(n.unit === undefined ? {} : { unit: n.unit }) };
}

/** The same value, as a key and an unchanged field see it: a text without its case and its outer blanks. */
export const sameKey = (a: Json | undefined, b: Json | undefined): boolean => keyText(a) === keyText(b);
export const keyText = (v: Json | undefined): string =>
  v === null || v === undefined
    ? ''
    : typeof v === 'string'
      ? `t:${folded(v)}`
      : `j:${JSON.stringify(plain(v))}`;
export const same = (a: Json | undefined, b: Json | undefined): boolean =>
  JSON.stringify(plain(a ?? null)) === JSON.stringify(plain(b ?? null));
/** The fields of an object in one order. */
const plain = (v: Json): Json =>
  isObject(v)
    ? Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, plain(v[k] ?? null)]),
      )
    : v;

/** The moment of a local time in its zone, by which times of several zones have one order. */
export function momentOf({ local, timeZone }: { local: string; timeZone: string }): number {
  const asUtc = Date.parse(`${local}:00Z`);
  const offset = (at: number): number => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      ...{ timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' },
      ...{ hour: '2-digit', minute: '2-digit', second: '2-digit' },
    }).formatToParts(at);
    const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
    return (
      Date.parse(`${p['year']}-${p['month']}-${p['day']}T${p['hour']}:${p['minute']}:${p['second']}Z`) -
      Math.floor(at / 1000) * 1000
    );
  };
  // Twice, as the first guess can lie on the other side of a change of the clocks.
  const first = asUtc - offset(asUtc);
  return asUtc - offset(first);
}

/** The order of two values of one field. Null for amounts of two currencies, which have none. */
export function orderOf(f: FieldDef, a: Json, b: Json): number | null {
  switch (f.type) {
    case 'number':
      return Number(a) - Number(b);
    case 'money': {
      const [x, y] = [a as { minor: number; currency: string }, b as { minor: number; currency: string }];
      return x.currency === y.currency ? x.minor - y.minor : null;
    }
    case 'datetime':
      return (
        momentOf(a as { local: string; timeZone: string }) -
        momentOf(b as { local: string; timeZone: string })
      );
    case 'select':
      // The options stand in the order of the owner: `lead` comes before `meeting`.
      return (f.options ?? []).indexOf(textOf(a)) - (f.options ?? []).indexOf(textOf(b));
    case 'date':
      return textOf(a) < textOf(b) ? -1 : textOf(a) > textOf(b) ? 1 : 0;
    case 'text':
    case 'person':
    case 'url':
      return folded(textOf(a)).localeCompare(folded(textOf(b)), 'en', { numeric: true });
  }
}

/** An amount in its smallest unit as the owner reads it: `-3.50 EUR`. */
export function amountText(minor: bigint, currency: string): string {
  const places = isCurrency(currency) ? digitsOf(currency) : 2;
  const [whole = '0', part = ''] = format(scaled({ c: minor, e: 0 }, places)).split('.');
  return `${whole}${places === 0 ? '' : `.${part.padEnd(places, '0')}`} ${currency}`;
}

/** A value in words for the owner. */
export function shown(v: Json | undefined): string {
  if (v === null || v === undefined) return '(empty)';
  if (typeof v === 'string') return v;
  if (isObject(v) && Number.isSafeInteger(v['minor']) && typeof v['currency'] === 'string')
    return amountText(BigInt(Number(v['minor'])), v['currency']);
  if (isObject(v) && typeof v['local'] === 'string')
    return `${v['local'].replace('T', ' ')} (${textOf(v['timeZone'])})`;
  return JSON.stringify(v);
}
