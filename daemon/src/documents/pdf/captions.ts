import { short } from '../answer.ts';
import { type Annotation, type Any, valueOf } from './fields.ts';
import { type OwnersPart, isInvitation, isUnseen } from './owners-fields.ts';

/** A text of a page, with the pieces of one line put together, as many programs write each word alone. */
export interface Printed {
  text: string;
  left: number;
  right: number;
  y: number;
  height: number;
}
export function printed(items: readonly Any[]): Printed[] {
  const out: Printed[] = [];
  for (const item of items) {
    // Dots lead the eye to a field and say nothing.
    if (!('str' in item) || /^[\s.]*$/.test(item.str)) continue;
    const [, , , , x = 0, y = 0] = item.transform;
    const last = out.at(-1);
    const height = item.height || 10;
    // The number of a line stands further off from its words than one word from the next.
    const most = height * (last !== undefined && last.text.trim().length <= 3 ? 3 : 1);
    if (last !== undefined && Math.abs(last.y - y) < 1 && x > last.left && x - last.right < most) {
      last.text += `${x - last.right > height * 0.15 ? ' ' : ''}${item.str}`;
      last.right = Math.max(last.right, x + item.width);
    } else out.push({ text: item.str, left: x, right: x + item.width, y, height });
  }
  return out.map((p) => ({ ...p, text: p.text.replaceAll(/(\s*\.){3,}/g, ' ').trim() }));
}

export interface Caption {
  text: string;
  /** Points between it and the field. */
  far: number;
}
export interface Captions {
  left?: Caption;
  right?: Caption;
  above?: Caption;
  below?: Caption;
}
/** As far as a caption may stand above or below its field, and to its right, in points. */
const [NEAR, NEXT] = [16, 12];

/** What is printed around a field: where a caption stands is the choice of whoever has made the form. */
export function captionsOf(
  { rect }: Annotation,
  texts: readonly Printed[],
  fields: readonly Annotation[],
): Captions {
  const [left = 0, bottom = 0, right = 0, top = 0] = rect;
  const isInLine = (t: Printed): boolean => t.y + t.height / 2 > bottom && t.y + t.height / 3 < top;
  const isOver = (t: Printed): boolean => t.left < right && t.right > left && !isInLine(t);
  const nearest = (
    is: (t: Printed) => boolean,
    far: (t: Printed) => number,
    most: number,
  ): Near | undefined =>
    texts
      .filter(is)
      .map((t) => ({ t, far: Math.max(0, far(t)) }))
      .filter((n) => n.far <= most)
      .sort((a, b) => a.far - b.far)[0];
  // What stands left of another field belongs to that one.
  const wall = Math.max(
    -Infinity,
    ...fields.flatMap(({ rect: [l = 0, b = 0, r = 0, t = 0] }) =>
      b < top && t > bottom && l < left - 1 && r <= left + 4 ? [r] : [],
    ),
  );
  const line = texts
    .filter((t) => isInLine(t) && t.right <= left + 4 && t.left >= wall - 4)
    .sort((a, b) => a.left - b.left);
  const last = line.at(-1);
  const behind = nearest(
    (t) => isInLine(t) && t.left >= right - 4,
    (t) => t.left - right,
    NEXT,
  );
  const over = nearest(
    (t) => isOver(t) && t.y >= bottom,
    (t) => t.y - top,
    NEAR,
  );
  const under = nearest(
    (t) => isOver(t) && t.y < bottom,
    (t) => bottom - t.y - t.height,
    NEAR,
  );
  return {
    ...(last === undefined
      ? {}
      : { left: { text: line.map((t) => t.text).join(' '), far: left - last.right } }),
    ...(behind === undefined ? {} : { right: { text: behind.t.text, far: behind.far } }),
    ...(over === undefined ? {} : { above: { text: blockEndingWith(over.t, texts), far: over.far } }),
    ...(under === undefined ? {} : { below: { text: under.t.text, far: under.far } }),
  };
}
interface Near {
  t: Printed;
  far: number;
}
/** A caption of several lines, of which the last one was found. */
function blockEndingWith(end: Printed, texts: readonly Printed[]): string {
  const lines = [end];
  for (let [top, n]: [Printed | undefined, number] = [end, 1]; top !== undefined && n < 4; n++) {
    const from: Printed = top;
    top = texts.find(
      (t) => t.y > from.y + 1 && t.y - from.y < from.height * 1.5 && Math.abs(t.left - from.left) < INDENT,
    );
    if (top !== undefined) lines.unshift(top);
  }
  return lines.map((t) => t.text).join(' ');
}
/** As far as the lines of one caption begin from each other, in points. */
const INDENT = 14;

/** Signs of a caption, and values of a list, that are named to whoever fills the form. */
const [SIGNS, MOST_OPTIONS] = [70, 40];

/** Every field of a page in the order of reading: its name, what is printed around it and what stands in it. */
export function fieldsOf(
  items: readonly Any[],
  annotations: readonly Annotation[],
  owners: ReadonlyMap<string, OwnersPart>,
): string {
  const texts = printed(items);
  const fields = shownFields(annotations);
  return [...fields]
    .sort((a, b) => (b.rect[3] ?? 0) - (a.rect[3] ?? 0) || (a.rect[0] ?? 0) - (b.rect[0] ?? 0))
    .map((a) => {
      const words = wordsOf(a, texts, fields);
      return `"${a.fieldName ?? ''}" ${stateOf(a, owners.get(a.fieldName ?? ''))}${words.length === 0 ? '' : ` (${words.join('; ')})`}`;
    })
    .join('\n');
}
const shownFields = (annotations: readonly Annotation[]): Annotation[] =>
  annotations.filter(
    (a) => a.subtype === 'Widget' && a.pushButton !== true && a.hidden !== true && !isUnseen(a),
  );
function wordsOf(a: Annotation, texts: readonly Printed[], fields: readonly Annotation[]): string[] {
  const { left, right, above, below } = captionsOf(a, texts, fields);
  return [
    ...(a.alternativeText ? [short(a.alternativeText, 2 * SIGNS)] : []),
    // The words of a box stand behind it nearly everywhere.
    ...(a.fieldType === 'Btn' && right !== undefined
      ? [`right: ${short(right.text, SIGNS)}`]
      : [
          ...(left === undefined ? [] : [`left: ${ending(left.text)}`]),
          ...(above === undefined ? [] : [`above: ${short(above.text, SIGNS)}`]),
          ...(above !== undefined || below === undefined ? [] : [`below: ${short(below.text, SIGNS)}`]),
        ]),
  ];
}
/** By which the words beside one of several places of a choice are found. */
export const choiceIn = (name: string, choice: string): string => `${name}\0${choice}`;
/**
 * The words beside each field of a page, by its name, so that whoever reads of a filled field sees which one it is. A
 * choice has words of its own at each of its places, so they are found by `choiceIn`.
 */
export function besideFields(items: readonly Any[], annotations: readonly Annotation[]): [string, string][] {
  const texts = printed(items);
  const fields = shownFields(annotations);
  return fields.flatMap((a) => {
    const words = a.fieldName == null ? [] : wordsOf(a, texts, fields);
    const name = a.fieldName ?? '';
    const key = a.radioButton === true ? choiceIn(name, String(a.buttonValue)) : name;
    return words.length === 0 ? [] : [[key, words.join('; ')] as [string, string]];
  });
}
/** The end of a line, which stands next to the field. */
const ending = (text: string): string => (text.length <= SIGNS ? text : `\u2026${text.slice(-SIGNS)}`);

function stateOf(a: Annotation, part: OwnersPart | undefined): string {
  const value = valueOf(a);
  if (part !== undefined) {
    const typed = typeof a.fieldValue === 'string' ? a.fieldValue : '';
    const is = value == null || isInvitation(typed) ? '' : 'filled in, ';
    return `${part === 'date' ? 'day of the signature' : 'signature'}: ${is}goes in when the owner tells you to sign`;
  }
  const said =
    value === undefined
      ? 'cannot be read'
      : value === null
        ? 'empty'
        : value.replaceAll(/^\[[^:]*: |\]$/g, '');
  const closed = a.readOnly === true ? ', closed' : '';
  if (a.fieldType === 'Btn')
    return `${a.radioButton === true ? `choice "${String(a.buttonValue)}"` : 'box'}: ${said}${closed}`;
  if (a.fieldType !== 'Ch') return `text: ${said}${closed}`;
  const options = (a.options ?? []).map((o) => `"${String(o.displayValue)}"`);
  const more = options.length > MOST_OPTIONS ? ` and ${options.length - MOST_OPTIONS} more` : '';
  return `one of ${options.slice(0, MOST_OPTIONS).join(', ')}${more}: ${said}${closed}`;
}
