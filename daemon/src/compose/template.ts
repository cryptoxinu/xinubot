import { createHash } from 'node:crypto';
import type { Json } from '@xinu/proto';
import type { HomeRepo } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { NotPlain, plainDocument } from '../plain-yaml.ts';
import type { JSONSchema } from '../models/types.ts';
import { argsFault } from '../tools/schema.ts';
import { type Block, type DocKind, type FreeBlock, KINDS, TREE, fieldsIn, isName, treeOf } from './tree.ts';

export const FIELD_TYPES = ['text', 'date', 'money', 'number'] as const;
/** The name of a template, as its folder is called. */
export const SLUG = '^[a-z0-9][a-z0-9-]{0,63}$';
export type FieldType = (typeof FIELD_TYPES)[number];

/** A form that the owner has confirmed. A document keeps the one that it began with (rule 2). */
export interface Template {
  kind: DocKind;
  fields: Record<string, FieldType>;
  /** In their order. What is fixed stands in every document of it, once and unchanged (rule 6). */
  blocks: { block: FreeBlock; isFixed: boolean }[];
}
export interface Pinned {
  slug: string;
  digest: string;
  body: Template;
}

export const digestOf = (v: unknown): string =>
  createHash('sha256')
    .update(typeof v === 'string' ? v : JSON.stringify(v))
    .digest('hex');
/** The look that ships (rule 35), as the maker of PDF files draws it. */
export const STYLE = { page: 'A4', dates: 'D MMMM YYYY', look: 'plain-1' } as const;
export const STYLE_DIGEST = digestOf(STYLE);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Lists with one piece may be written as that piece alone, as a person writes them. */
function written(block: Record<string, unknown>): Record<string, unknown> {
  const line = (v: unknown): unknown => (Array.isArray(v) || v === undefined ? v : [v]);
  const lines = (v: unknown): unknown => (Array.isArray(v) ? v.map(line) : v);
  const { text, items, head, rows, ...rest } = block;
  return {
    ...rest,
    ...(text === undefined ? {} : { text: line(text) }),
    ...(items === undefined ? {} : { items: lines(items) }),
    ...(head === undefined ? {} : { head: lines(head) }),
    ...(rows === undefined ? {} : { rows: Array.isArray(rows) ? rows.map(lines) : rows }),
  };
}

const BLOCKS: JSONSchema = {
  ...{ type: 'object', properties: { blocks: TREE }, required: ['blocks'], additionalProperties: false },
};

/** A template as its file says it. Throws for one that is no template, with what is wrong in it. */
export function templateOf(text: string): Template {
  const wrong = (why: string): never => {
    throw new XinuError('invalid_argument', `the template cannot be used: ${why}`, { field: 'template' });
  };
  let given: unknown;
  try {
    given = plainDocument(text).doc.toJS();
  } catch (e) {
    if (e instanceof NotPlain) return wrong(e.message);
    throw e;
  }
  if (!isRecord(given)) return wrong('it holds no names');
  const { kind, fields = {}, blocks, ...rest } = given;
  const spare = Object.keys(rest)[0];
  if (spare !== undefined) return wrong(`nobody knows "${spare}"`);
  if (!KINDS.some((k) => k === kind)) return wrong(`kind is one of ${KINDS.join(', ')}`);
  if (!isRecord(fields)) return wrong('fields are names with their types');
  for (const [name, type] of Object.entries(fields)) {
    if (!isName(name)) return wrong(`"${name}" is no name for a field`);
    if (!FIELD_TYPES.some((t) => t === type))
      return wrong(`the type of ${name} is one of ${FIELD_TYPES.join(', ')}`);
  }
  if (!Array.isArray(blocks) || !blocks.every(isRecord)) return wrong('blocks are a list');
  const plain = blocks.map((b) =>
    written(Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'fixed'))),
  );
  const fault = argsFault(BLOCKS, { blocks: plain as Json });
  if (fault !== null) return wrong(fault);
  const tree = treeOf(plain);
  const all = tree.map((block, i) => {
    if (block.t === 'fixed') return wrong(`the block ${block.id} leads to another template`);
    if (block.t === 'picture') return wrong(`the block ${block.id} is a picture, and a template holds none`);
    const unknown = fieldsIn(block).find((f) => !(f in fields));
    if (unknown !== undefined) return wrong(`the field ${unknown} has no type`);
    return { block, isFixed: blocks[i]?.['fixed'] === true };
  });
  return { kind: kind as DocKind, fields: fields as Record<string, FieldType>, blocks: all };
}

/** What is in force in `home/`: the owner put it there, or has said yes to it (rule 3). */
export function pinned(r: Reader, home: HomeRepo, space: string, slug: string): Pinned {
  const text = home.view(r)?.read(`spaces/${space}/templates/${slug}/template.yaml`) ?? null;
  if (text === null)
    throw new XinuError(
      'not_found',
      'there is no such template in this space. Start without one, or ask the owner for a document to make it of',
      { field: 'template' },
    );
  return { slug, digest: digestOf(text), body: templateOf(text) };
}

/** The tree that a document of this template begins with. */
export const outlineOf = ({ blocks }: Template): Block[] =>
  blocks.map(({ block, isFixed }) => (isFixed ? { id: block.id, t: 'fixed', ref: block.id } : block));

/** Each fixed block stands once and in the order of the template, and no block says that it is one of others (rule 17). */
export function requireFixed(tree: readonly Block[], template: Template | null): void {
  const wanted = (template?.blocks ?? []).flatMap(({ block, isFixed }) => (isFixed ? [block.id] : []));
  const there = tree.flatMap((b) => (b.t === 'fixed' ? [b.ref] : []));
  if (wanted.join() === there.join()) return;
  throw new XinuError(
    'invalid_argument',
    wanted.length === 0
      ? 'this document has no template, so it has no fixed blocks'
      : `the fixed blocks of the template stand each once and in this order: ${wanted.join(', ')}`,
    { field: 'tree' },
  );
}

/** A block as it is printed: a fixed one is that of the template. */
export interface Printed {
  block: FreeBlock;
  isFixed: boolean;
}
export function printed(tree: readonly Block[], template: Template | null): Printed[] {
  const fixed = new Map((template?.blocks ?? []).map(({ block }) => [block.id, block]));
  return tree.map((b) => {
    if (b.t !== 'fixed') return { block: b, isFixed: false };
    const block = fixed.get(b.ref);
    if (block === undefined) throw new XinuError('conflict', `the fixed block ${b.ref} is not there`);
    return { block, isFixed: true };
  });
}
