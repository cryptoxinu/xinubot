import { drawnAlone, withoutUnseen } from '../documents/make/letters.ts';
import { XinuError } from '../errors.ts';
import type { Printed } from './template.ts';
import { type FreeBlock, type Inline, fieldsIn } from './tree.ts';

/** The values as they stand on the page, by the name of the field. */
export type Values = Readonly<Record<string, string>>;

/** What stands in the place of a value that nobody has given yet. */
export const openPlace = (field: string): string => `[${field}]`;

const oneLine = (text: string): string => withoutUnseen(text).replaceAll(/\s+/g, ' ');
const textOf = (piece: Inline, values: Values): string =>
  typeof piece === 'string'
    ? oneLine(piece)
    : 'field' in piece
      ? oneLine(values[piece.field] ?? openPlace(piece.field))
      : oneLine(piece.text);
/** No sign of a text is a mark of the maker: it is printed as it is. */
const plain = (text: string): string => text.replaceAll(/[\\`*_{}[\]()#+\-.!|>~$]/g, String.raw`\$&`);
function marked(piece: Inline, values: Values): string {
  const text = textOf(piece, values);
  if (typeof piece === 'string' || 'field' in piece) return plain(text);
  const inside = text.trim();
  if (inside === '') return text;
  const mark = piece.style === 'b' ? '**' : '*';
  const [before, after] = [text.startsWith(' ') ? ' ' : '', text.endsWith(' ') ? ' ' : ''];
  return `${before}${mark}${plain(inside)}${mark}${after}`;
}
/** One line of a text with its values. No sign in it is a mark of the maker, but bold and italic are. */
export const lineIn = (pieces: readonly Inline[], values: Values): string =>
  pieces
    .map((p) => marked(p, values))
    .join('')
    .trim();
const row = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;

/** The empty box for a signature: a name above it, and room that nothing is written into (rule 23). */
const BOX = '<br><br><br>';

function markdownOf(b: Exclude<FreeBlock, { t: 'picture' }>, values: Values): string {
  switch (b.t) {
    case 'heading':
      return `${'#'.repeat(b.level)} ${lineIn(b.text, values)}`;
    case 'para': {
      const text = lineIn(b.text, values);
      // The maker takes it for the sign of a list, and there is no way to say that it is none.
      if (text.startsWith('•'))
        throw new XinuError('invalid_argument', `the block ${b.id} begins with •. Make it a list`, {
          field: 'tree',
        });
      return text;
    }
    case 'list':
      return b.items.map((item, i) => `${b.ordered ? `${i + 1}.` : '-'} ${lineIn(item, values)}`).join('\n');
    case 'table': {
      const cells = (all: readonly Inline[][]): string => row(all.map((c) => lineIn(c, values)));
      return [cells(b.head), row(b.head.map(() => '---')), ...b.rows.map(cells)].join('\n');
    }
    case 'page_break':
      return String.raw`\newpage`;
    case 'sign_here':
      return [row([plain(oneLine(b.who).trim())]), row(['---']), row([BOX])].join('\n');
  }
}
/** The text that the maker of PDF files gets. */
export function markdown(all: readonly Printed[], values: Values): string {
  let n = 0;
  return all
    .map(({ block }) =>
      block.t === 'picture' ? String.raw`\picture ${++n} ${block.width ?? 0}` : markdownOf(block, values),
    )
    .join('\n\n');
}

/** What has to stand in the finished file for one block, without blanks, as the checks look for it. */
export interface Part {
  id: string;
  t: FreeBlock['t'];
  isFixed: boolean;
  /** In their order. Of a table each is a cell, and the first `head` of them stand again on each new page. */
  texts: string[];
  head: number;
  /** The values that stand in it. */
  values: { field: string; text: string }[];
}
/** One form of a text, whatever the reader makes of its blanks and joined letters. */
export const dense = (text: string): string =>
  drawnAlone(withoutUnseen(text))
    .replaceAll(/[\s\u00a0|]+/g, '')
    .normalize('NFKC');

export const partsOf = (all: readonly Printed[], values: Values): Part[] =>
  all.map(({ block, isFixed }) => ({
    ...{ id: block.id, t: block.t, isFixed, texts: textsOf(block, values).map(dense) },
    head: block.t === 'table' ? block.head.length : 0,
    values: fieldsIn(block).flatMap((field) => {
      const text = values[field];
      return text === undefined ? [] : [{ field, text: dense(text) }];
    }),
  }));
function textsOf(b: FreeBlock, values: Values): string[] {
  const words = (pieces: readonly Inline[]): string => pieces.map((p) => textOf(p, values)).join('');
  switch (b.t) {
    case 'heading':
    case 'para':
      return [words(b.text)];
    case 'list':
      return b.items.map((item, i) => `${b.ordered ? `${i + 1}.` : '•'}${words(item)}`);
    case 'table':
      return [...b.head, ...b.rows.flat()].map(words);
    case 'sign_here':
      return [b.who];
    case 'page_break':
    case 'picture':
      return [];
  }
}
