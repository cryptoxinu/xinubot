import { seenBy } from './held.ts';

/** What is written over a page: a field of a form, or a text that somebody typed onto it. */
export interface Annotation {
  /** The name of its object, as `13R`, by which the steps of the drawing name it too. */
  id?: string;
  subtype: string;
  rect: number[];
  /** `Tx` a text, `Btn` a box or a button, `Ch` a choice, `Sig` a signature. */
  fieldType?: string | null;
  fieldValue?: unknown;
  fieldName?: string | null;
  alternativeText?: string | null;
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  password?: boolean;
  exportValue?: unknown;
  buttonValue?: unknown;
  hidden?: boolean;
  noView?: boolean;
  contentsObj?: { str: string };
  /** The lines of its picture. */
  textContent?: string[];
  readOnly?: boolean;
  /** Scripts by occasion. They are read and never run. */
  actions?: ReadonlyMap<string, readonly string[]> | null;
  options?: { exportValue: unknown; displayValue: unknown }[];
}
export interface Item {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}
export type Any = Item | { type: string };

export interface PageFields {
  /** Fields and boxes with a value, those that are empty, and those that nobody here can read. */
  filled: number;
  empty: number;
  unread: number;
  /** Names of the empty ones, for a page that holds nothing else. */
  names: string[];
}

/** What a box has as its value when nobody gave it a name: that it is on. */
const ONLY_ON = /^(?:yes|on|off|true|x|ja|oui|\d{0,3}|choice ?\d+)$/i;
const MOST_LABEL = 60;
/** Which of several boxes in a line one is: its own value where that says something, else its name. */
function labelOf(a: Annotation): string {
  const own = a.checkBox === true ? a.exportValue : a.buttonValue;
  const value = typeof own === 'string' ? own.trim() : '';
  const name = [a.alternativeText, a.fieldName].find((n) => n != null && n.trim() !== '')?.trim() ?? '';
  const label =
    value !== '' && (!ONLY_ON.test(value) || (a.radioButton === true && !/^\d*$/.test(value)))
      ? value
      : a.radioButton === true
        ? `${name} ${value}`.trim()
        : name;
  return label.replaceAll(/["\s]+/g, ' ').slice(0, MOST_LABEL);
}

/** The text for one field. Null: it is empty. Undefined: it cannot be read. */
export function valueOf(a: Annotation): string | null | undefined {
  const { fieldValue: value, fieldType = '' } = a;
  switch (fieldType ?? '') {
    case 'Tx': {
      if (a.password === true) return undefined;
      if (typeof value !== 'string') return value == null ? null : undefined;
      const text = value.trim();
      if (text === '') return null;
      // A number is held as bare digits with a point, also where the form shows it with a comma.
      const seen = seenBy(text, a.actions?.get('Format')?.[0]);
      return `[filled in: ${text.replaceAll(/\s*[\r\n]+\s*/g, ' / ')}${seen === null ? '' : `, shown as ${seen}`}]`;
    }
    case 'Ch': {
      const all = (Array.isArray(value) ? value : [value]).filter((v) => typeof v === 'string' && v !== '');
      return all.length === 0 ? null : `[filled in: ${all.join(', ')}]`;
    }
    case 'Btn': {
      const own = a.checkBox === true ? a.exportValue : a.buttonValue;
      if (value !== null && typeof value !== 'string') return undefined;
      const label = labelOf(a);
      return `[box${label === '' ? '' : ` "${label}"`}: ${value !== null && value !== 'Off' && value === own ? 'yes' : 'no'}]`;
    }
    default:
      return undefined;
  }
}

/** A text of a page without what a script would show. A page of a new file has none, and shows the same all the same. */
export const withoutShown = (text: string): string =>
  text.replaceAll(/(\[filled in: [^\]]*?), shown as [^\]]*\]/g, '$1]');

/** Parts a text in which a field lies, as the gap in `Yes     No`, at the blank that is nearest to the field. */
function split(item: Item, left: number): [Item, Item] | null {
  const [a = 1, b = 0, c = 0, d = 1, x = 0, y = 0] = item.transform;
  const want = ((left - x) / item.width) * item.str.length;
  const gaps = [...item.str.matchAll(/\s+/g)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  const gap = gaps
    .filter((g) => g.from > 0 && g.to < item.str.length)
    .sort((g, h) => Math.abs((g.from + g.to) / 2 - want) - Math.abs((h.from + h.to) / 2 - want))[0];
  if (gap === undefined) return null;
  const at = (n: number): number => (n / item.str.length) * item.width;
  return [
    { ...item, str: item.str.slice(0, gap.from), width: Math.min(at(gap.from), left - x), hasEOL: false },
    {
      ...{ ...item, str: item.str.slice(gap.to), width: item.width - at(gap.to) },
      transform: [a, b, c, d, x + at(gap.to), y],
    },
  ];
}

/** Puts the text of a field at its own place in its line, else between the lines above and below it. */
function placed(items: Any[], str: string, rect: readonly number[]): void {
  const [left = 0, bottom = 0, right = 0, top = 0] = rect;
  const middle = (bottom + top) / 2;
  const [width, all] = [
    Math.max(0, right - left),
    [] as { i: number; x: number; y: number; height: number }[],
  ];
  let below = -1;
  items.forEach((item, i) => {
    if (!('str' in item) || item.str.trim() === '') return;
    const [, , , , x = 0, y = 0] = item.transform;
    const height = item.height || 10;
    if (middle > y - height * 0.8 && middle < y + height * 1.6) all.push({ i, x, y, height });
    else if (below < 0 && y < middle) below = i;
  });
  if (all.length === 0) {
    const alone = { str, width, height: 10, transform: [1, 0, 0, 1, left, bottom], hasEOL: true };
    items.splice(below < 0 ? items.length : below, 0, alone);
    return;
  }
  // Lines can stand close together, so the one counts whose letters lie on the height of the field.
  const off = (l: (typeof all)[number]): number => Math.abs(middle - l.y - l.height * 0.35);
  const own = all.reduce((a, b) => (off(b) < off(a) ? b : a));
  const line = all.filter((l) => Math.abs(l.y - own.y) < own.height * 0.5);
  const made = { str, width, height: own.height, transform: [1, 0, 0, 1, left, own.y], hasEOL: false };
  const before = line.filter((l) => l.x <= left + 1).sort((a, b) => b.x - a.x)[0];
  if (before === undefined) {
    items.splice(line.reduce((a, b) => (b.x < a.x ? b : a)).i, 0, made);
    return;
  }
  const beside = items[before.i] as Item;
  const parts = before.x + beside.width > right ? split(beside, left) : null;
  if (parts === null)
    items.splice(before.i, 1, { ...beside, hasEOL: false }, { ...made, hasEOL: beside.hasEOL });
  else items.splice(before.i, 1, parts[0], made, parts[1]);
}

/** Adds the fields to the texts of a page, each at its place and marked as such, also those that are empty. */
export function withFields(
  items: readonly Any[],
  annotations: readonly Annotation[],
): { items: Any[]; fields: PageFields } {
  const out = [...items];
  const fields: PageFields = { filled: 0, empty: 0, unread: 0, names: [] };
  // From the top to the bottom and from left to right, as they are read.
  const sorted = [...annotations].sort(
    (a, b) => (b.rect[3] ?? 0) - (a.rect[3] ?? 0) || (a.rect[0] ?? 0) - (b.rect[0] ?? 0),
  );
  for (const a of sorted) {
    const isTyped = a.subtype === 'FreeText';
    if (!isTyped && (a.subtype !== 'Widget' || a.pushButton === true)) continue;
    const typed = a.contentsObj?.str.trim() ?? '';
    const text = isTyped
      ? typed === ''
        ? null
        : `[typed in: ${typed.replaceAll(/\s+/g, ' ')}]`
      : valueOf(a);
    if (text === undefined) fields.unread++;
    else if (text === null) {
      if (isTyped) continue;
      fields.empty++;
      const name = [a.alternativeText, a.fieldName].find((n) => n != null && n !== '') ?? '';
      if (name !== '') fields.names.push(name);
      // Else the next value in the line would seem to belong to the words before the gap.
      if (a.hidden !== true && a.noView !== true) placed(out, '[empty]', a.rect);
    } else {
      fields.filled++;
      placed(
        out,
        a.hidden === true || a.noView === true ? text.replace(/^\[/, '[not shown, ') : text,
        a.rect,
      );
    }
  }
  return { items: out, fields };
}
