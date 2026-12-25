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
      return `[box: ${value !== null && value !== 'Off' && value === own ? 'yes' : 'no'}]`;
    }
    default:
      return undefined;
  }
}

/** Puts the text beside what stands to its left in the same line, else between the lines above and below it. */
function placed(items: Any[], str: string, rect: readonly number[]): void {
  const [left = 0, bottom = 0, right = 0, top = 0] = rect;
  const middle = (bottom + top) / 2;
  const at = (item: Any): { x: number; y: number; isIn: boolean } | null => {
    if (!('str' in item) || item.str.trim() === '') return null;
    const [, , , , x = 0, y = 0] = item.transform;
    const height = item.height || 10;
    return { x, y, isIn: middle > y - height * 0.8 && middle < y + height * 1.6 };
  };
  let [beside, below, last] = [-1, -1, -1];
  items.forEach((item, i) => {
    const p = at(item);
    if (p === null) return;
    last = i;
    if (p.isIn && p.x <= left + 1) beside = i;
    if (below < 0 && !p.isIn && p.y < middle) below = i;
  });
  const width = Math.max(0, right - left);
  if (beside >= 0) {
    const before = items[beside] as Item;
    const [, , , , , y = 0] = before.transform;
    const made = {
      str,
      width,
      height: before.height,
      transform: [1, 0, 0, 1, left, y],
      hasEOL: before.hasEOL,
    };
    items.splice(beside, 1, { ...before, hasEOL: false }, made);
    return;
  }
  const alone = { str, width, height: 10, transform: [1, 0, 0, 1, left, bottom], hasEOL: true };
  // Several fields in one line stay in it.
  items.splice(below < 0 ? last + 1 : below, 0, alone);
}

/** Adds what is filled in to the texts of a page, each at its place and marked as such. */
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
