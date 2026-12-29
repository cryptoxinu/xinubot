import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { JSONSchema } from '../models/types.ts';

export const KINDS = ['letter', 'report', 'one_pager', 'contract'] as const;
/** A deck has a tree of its own, and a form is a file of the owner that is filled in (L51b). */
export type DocKind = (typeof KINDS)[number] | 'deck' | 'form';

export type Inline = string | { field: string } | { style: 'b' | 'i'; text: string };
/** What a document is made of. A model writes these, and never a file or the value of a field (rule 1). */
export type Block =
  | { id: string; t: 'heading'; level: 1 | 2 | 3; text: Inline[] }
  | { id: string; t: 'para'; text: Inline[] }
  | { id: string; t: 'list'; ordered: boolean; items: Inline[][] }
  | { id: string; t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { id: string; t: 'page_break' }
  /** A JPEG that was drawn here of a file of the owner or of this conversation, by its digest. */
  | { id: string; t: 'picture'; picture: string; width?: number }
  /** A block of the template that nobody changes, put in by code. */
  | { id: string; t: 'fixed'; ref: string }
  /** An empty place. Nothing writes into it (rule 23). */
  | { id: string; t: 'sign_here'; who: string };
export type FreeBlock = Exclude<Block, { t: 'fixed' }>;

const MOST_BLOCKS = 300;
const NAME = '^[a-z][a-z0-9_]{0,39}$';
export const isName = (name: string): boolean => new RegExp(NAME).test(name);

const inline: Json = {
  anyOf: [
    { type: 'string', maxLength: 5000 },
    {
      ...{ type: 'object', additionalProperties: false },
      properties: {
        field: { type: 'string', pattern: NAME },
        style: { type: 'string', enum: ['b', 'i'] },
        text: { type: 'string', maxLength: 5000 },
      },
    },
  ],
};
const inlines: Json = { type: 'array', maxItems: 200, items: inline };
/** All forms in one, as most providers take no choice between forms. `treeOf` holds each block to its own. */
export const TREE: JSONSchema = {
  ...{ type: 'array', minItems: 1, maxItems: MOST_BLOCKS },
  items: {
    ...{ type: 'object', required: ['id', 't'], additionalProperties: false },
    properties: {
      id: { type: 'string', pattern: NAME },
      t: {
        type: 'string',
        enum: ['heading', 'para', 'list', 'table', 'page_break', 'picture', 'fixed', 'sign_here'],
      },
      level: { type: 'integer', minimum: 1, maximum: 3 },
      text: inlines,
      ordered: { type: 'boolean' },
      items: { type: 'array', minItems: 1, maxItems: 200, items: inlines },
      head: { type: 'array', minItems: 1, maxItems: 8, items: inlines },
      rows: {
        ...{ type: 'array', maxItems: 300 },
        items: { type: 'array', minItems: 1, maxItems: 8, items: inlines },
      },
      file: { type: 'string', minLength: 1, maxLength: 4096 },
      picture: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      width: { type: 'integer', minimum: 10, maximum: 100 },
      ref: { type: 'string', pattern: NAME },
      who: { type: 'string', minLength: 1, maxLength: 80 },
    },
  },
  description:
    'heading: level, text. para: text. list: ordered, items. table: head, rows. picture: file, a photo or drawing of the owner or of this conversation, and width in percent of the line; one that stands there already keeps its `picture`. fixed: ref, a fixed block of the template. sign_here: who, stays empty. In a deck a heading begins a slide, a list is its bullets, a table its table, and a para is what is said to it. text, an item and a cell are lists of "words", {field} for a value and {style: "b"|"i", text}',
};

const OF: Readonly<Record<Block['t'], readonly string[]>> = {
  ...{ heading: ['level', 'text'], para: ['text'], list: ['ordered', 'items'], table: ['head', 'rows'] },
  ...{ page_break: [], picture: ['picture'], fixed: ['ref'], sign_here: ['who'] },
};
const MAY: Partial<Record<Block['t'], readonly string[]>> = { picture: ['width'] };
const wrong = (id: string, why: string): never => {
  throw new XinuError('invalid_argument', `the block ${id} ${why}`, { field: 'tree' });
};

/** Each block has what its kind has, and nothing else. The JSON schema has been checked before. */
export function treeOf(given: readonly unknown[]): Block[] {
  const ids = new Set<string>();
  return given.map((one) => {
    const block = one as Record<string, unknown> & { id: string; t: Block['t'] };
    const { id, t, ...rest } = block;
    if (ids.has(id)) wrong(id, 'is there twice');
    ids.add(id);
    const wanted = OF[t];
    const names = Object.keys(rest);
    const missing = wanted.find((k) => !names.includes(k));
    if (missing !== undefined) wrong(id, `needs ${missing}`);
    const spare = names.find((k) => !wanted.includes(k) && MAY[t]?.includes(k) !== true);
    if (spare !== undefined) wrong(id, `takes no ${spare}`);
    const made = block as unknown as Block;
    for (const piece of piecesIn(made)) {
      if (typeof piece === 'string') continue;
      const keys = Object.keys(piece).sort().join();
      if (keys !== 'field' && keys !== 'style,text')
        wrong(id, 'has a piece that is neither a field nor words');
    }
    if (made.t === 'table' && made.rows.some((r) => r.length !== made.head.length))
      wrong(id, 'has a row with another number of cells than its head');
    if (!WORDLESS.includes(t) && isEmpty(made)) wrong(id, 'has no text');
    return made;
  });
}
const WORDLESS: readonly Block['t'][] = ['page_break', 'picture', 'fixed', 'sign_here'];
const isEmpty = (b: Block): boolean =>
  piecesIn(b).every((p) => (typeof p === 'string' ? p.trim() === '' : 'text' in p && p.text.trim() === ''));

/** Each run of text that stands by itself on the page: a heading, an item, a cell, a label. Two of them never read as one. */
export function runsIn(b: Block): Inline[][] {
  switch (b.t) {
    case 'heading':
    case 'para':
      return [b.text];
    case 'list':
      return b.items;
    case 'table':
      return [...b.head, ...b.rows.flat()];
    case 'sign_here':
      return [[b.who]];
    case 'page_break':
    case 'picture':
    case 'fixed':
      return [];
  }
}
/** Every piece of text in a block. */
export const piecesIn = (b: Block): Inline[] => runsIn(b).flat();
export const fieldsIn = (b: Block): string[] => [
  ...new Set(piecesIn(b).flatMap((p) => (typeof p === 'object' && 'field' in p ? [p.field] : []))),
];
/** The pictures of a document, in the order in which they stand in it. */
export const picturesIn = (blocks: readonly Block[]): string[] =>
  blocks.flatMap((b) => (b.t === 'picture' ? [b.picture] : []));
