import { insideQuotes } from '../policy/outside-name.ts';
import type { Printed } from './template.ts';
import { type Part, type Values, dense, partsOf } from './print.ts';
import { figuresIn, isSaid } from './figures.ts';
import { type DocKind, type Inline, fieldsIn, runsIn } from './tree.ts';

export const CHECKS = [
  ...([
    'placeholder_left',
    'text_cut',
    'empty_page',
    'heading_alone',
    'font_replaced',
    'page_limit',
  ] as const),
  ...(['field_place', 'unsourced_figure', 'outside_reference', 'fixed_text'] as const),
] as const;
/** Of a file that the owner gave back (L51b): what is not as it was, and what nobody could hold against it. */
type OfReturned = 'returned_change' | 'returned_unsure';
export interface Finding {
  check: (typeof CHECKS)[number] | OfReturned;
  /** From 1. */
  page?: number;
  block?: string;
  detail: string;
}
export interface Built {
  bytes: Buffer;
  /** The text of each page, by a reader that shares nothing with the writer. */
  pages: readonly string[];
  /** What in the file leads outside. */
  leadsOut: readonly string[];
}
export interface Wanted {
  kind: DocKind;
  printed: readonly Printed[];
  values: Values;
  /** All that the owner has said in this conversation. */
  said: string;
}

/** `[1]` is a note, and `[sic]` and `[…]` belong to a quotation. */
const PLACEHOLDER =
  /\{\{[^}]*\}\}|\[(?!sic\]|[\d\s,;\u2013-]+\]|[.\u2026\s]+\])[^\]]{1,60}\]|\b(?:TBD|TODO|XXX+)\b|[Ll]orem ipsum|_{4,}/;
const shortly = (text: string): string => (text.length > 60 ? `${text.slice(0, 60)}…` : text);

/** Everything that keeps a file from being finished (rules 7 to 9, 12). Empty: it is. */
export function findingsOf(built: Built, w: Wanted): Finding[] {
  const parts = partsOf(w.printed, w.values);
  const own = built.pages.map((text, i) => withoutNumber(dense(text), i, built.pages.length));
  return [
    ...placeholders(w),
    ...standing(own, parts),
    // A page may hold a picture and no word.
    ...(own.filter((text) => text === '').length <= w.printed.filter((p) => p.block.t === 'picture').length
      ? []
      : own
    ).flatMap((text, i): Finding[] =>
      text === '' ? [{ check: 'empty_page', page: i + 1, detail: `page ${i + 1} is empty` }] : [],
    ),
    ...fonts(built.bytes),
    ...length(w.kind, own.length),
    ...figures(w),
    ...built.leadsOut.map((what): Finding => ({ check: 'outside_reference', detail: shortly(what) })),
  ];
}

/** The maker puts the number at the foot of each page when there is more than one. */
function withoutNumber(text: string, i: number, count: number): string {
  const number = `${i + 1}/${count}`;
  return count > 1 && text.endsWith(number) ? text.slice(0, -number.length) : text;
}

export function placeholders({ printed, values }: Wanted): Finding[] {
  return printed.flatMap(({ block, isFixed }): Finding[] => {
    const open = fieldsIn(block).filter((f) => values[f] === undefined);
    // A form of the owner may have brackets of its own. What it left open are its fields.
    const left = isFixed
      ? undefined
      : runsIn(block)
          .flatMap(literals)
          .find((text) => PLACEHOLDER.test(text));
    return [
      ...open.map((f): Finding => ({
        ...{ check: 'placeholder_left', block: block.id },
        detail: `the field ${f} has no value yet`,
      })),
      ...(left === undefined
        ? []
        : [
            {
              ...{ check: 'placeholder_left' as const, block: block.id },
              detail: `"${insideQuotes(shortly(PLACEHOLDER.exec(left)?.[0] ?? ''))}" stands for something that is still missing`,
            },
          ]),
    ];
  });
}
/** The words that the model wrote itself, with neighbours joined as they stand on the page. */
export function literals(pieces: readonly Inline[]): string[] {
  const all: string[] = [''];
  for (const p of pieces) {
    if (typeof p === 'object' && 'field' in p) all.push('');
    else all.push((all.pop() ?? '') + (typeof p === 'string' ? p : p.text));
  }
  return all.filter((text) => text.trim() !== '');
}

/**
 * The file is read from its first sign to its last, and each block has to stand at its place, whole and unchanged, with
 * nothing between two of them. So a value counts only where it belongs, and a fixed block that is missing, doubled, moved
 * or changed is found. What stands behind the first fault has no place any more, so it alone is named.
 */
function standing(pages: readonly string[], parts: readonly Part[]): Finding[] {
  const all = pages.join('');
  const ends: number[] = [];
  let sum = 0;
  for (const p of pages) ends.push((sum += p.length));
  const pageAt = (at: number): number =>
    Math.max(
      0,
      ends.findIndex((end) => at < end),
    ) + 1;
  const alone: Finding[] = [];
  let at = 0;
  for (const [i, part] of parts.entries()) {
    const end = part.t === 'table' ? endOfTable(all, at, part, pages.length) : endOf(all, at, part);
    if (end === null) {
      const broken = part.values.find((v) => !all.slice(at).includes(v.text));
      const check = part.isFixed ? 'fixed_text' : part.values.length > 0 ? 'field_place' : 'text_cut';
      const what =
        check === 'fixed_text'
          ? 'this fixed block does not stand here as the template has it'
          : check === 'field_place'
            ? `the value of ${(broken ?? part.values[0])?.field ?? ''} does not stand at its place`
            : 'this text is not whole in the file';
      return [...alone, { check, page: pageAt(at), block: part.id, detail: what }];
    }
    const goesOn = i < parts.length - 1 && parts[i + 1]?.t !== 'picture';
    if (part.t === 'heading' && ends.includes(end) && goesOn)
      alone.push({
        ...{ check: 'heading_alone', page: pageAt(end - 1), block: part.id },
        detail: 'the heading stands at the foot of its page, and its text on the next',
      });
    at = end;
  }
  return at === all.length
    ? alone
    : [
        ...alone,
        { check: 'text_cut', page: pageAt(at), detail: 'something stands in the file that nobody wrote' },
      ];
}
function endOf(all: string, at: number, { texts }: Part): number | null {
  const text = texts.join('');
  return all.startsWith(text, at) ? at + text.length : null;
}
const signsOf = (text: string): string => [...text].sort().join('');
/** Lines of neighbouring cells stand between each other, so their signs are counted, and each value has to be whole. */
function endOfTable(all: string, at: number, { texts, head, values }: Part, pages: number): number | null {
  const body = texts.join('');
  const names = texts.slice(0, head).join('');
  for (let again = 0; again < pages; again++) {
    const wanted = body + names.repeat(again);
    const there = all.slice(at, at + wanted.length);
    if (there.length === wanted.length && signsOf(there) === signsOf(wanted))
      return values.every((v) => there.includes(v.text)) ? at + wanted.length : null;
    if (names === '') return null;
  }
  return null;
}

/** Every font lies in the file, so that no reader puts one of its own in its place. The maker writes its objects as text. */
function fonts(bytes: Buffer): Finding[] {
  const text = bytes.toString('latin1');
  const count = (form: RegExp): number => text.match(form)?.length ?? 0;
  const [described, inside] = [count(/\/Type\s*\/FontDescriptor\b/g), count(/\/FontFile[23]?\s+\d+ \d+ R/g)];
  return described > 0 && described === inside
    ? []
    : [{ check: 'font_replaced', detail: 'a font of the text does not lie in the file' }];
}
function length(kind: DocKind, count: number): Finding[] {
  return kind !== 'one_pager' || count <= 1
    ? []
    : [{ check: 'page_limit', detail: `it has ${count} pages, and a one-pager has one` }];
}

/** A figure that a model wrote itself needs a source: a field, or the owner's own words (rule 8). */
export function figures({ printed, said }: Wanted): Finding[] {
  return printed.flatMap(({ block, isFixed }): Finding[] => {
    if (isFixed) return [];
    const without = figuresIn(block).find((figure) => !isSaid(said, figure));
    return without === undefined
      ? []
      : [
          {
            ...{ check: 'unsourced_figure', block: block.id },
            detail: `"${insideQuotes(shortly(without))}" has no source. Make it a field, or leave it out`,
          },
        ];
  });
}
