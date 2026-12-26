import type { Json, JsonObject } from '@xinu/proto';
import type { JSONSchema } from '../models/types.ts';
import { XinuError } from '../errors.ts';
import { SIGNED } from '../tools/files/document-tool.ts';
import { argsFault } from '../tools/schema.ts';
import type { JobKind, JobOptions, LaterKind } from './types.ts';

export const KINDS: readonly JobKind[] = ['pdf.pages', 'pdf.ocr', 'pdf.to_images', 'pdf.compare'];
export const LATER: readonly LaterKind[] = ['pdf.redact', 'pdf.to_word', 'pdf.to_workbook'];
/** The files that one job takes. Two are compared, and only pages are put together from more than one. */
export const MOST_INPUTS = 10;
/** The pictures that one job gives: each of them is shown to the owner. */
export const MOST_PICTURES = 20;

const pages: Json = { type: 'string', pattern: '^[\\d ,-]{1,400}$', description: 'as "1-3, 7, 9-"' };
const take: Json = {
  ...{ type: 'array', minItems: 1, maxItems: 100 },
  items: {
    ...{ type: 'object', required: ['input', 'pages'], additionalProperties: false },
    properties: {
      input: { type: 'integer', minimum: 1, maximum: MOST_INPUTS },
      pages,
      rotate: { type: 'integer', enum: [0, 90, 180, 270] },
    },
  },
  description: 'in the order of the new file. input: which of inputs, from 1; rotate: clockwise',
};
const languages: Json = {
  ...{ type: 'array', maxItems: 8, description: 'of the scan, as de-DE. Left out: they are found' },
  items: { type: 'string', pattern: '^[a-z]{2,3}(-[A-Za-z]{2,4})?$' },
};
const maxEdge: Json = {
  ...{ type: 'integer', minimum: 64, maximum: 4096, description: 'dots of the longer side' },
};

const closed = (properties: Record<string, Json>): JSONSchema => ({
  ...{ type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
});
/** What each kind takes, and nothing else (rule 1). */
const SCHEMAS: Readonly<Record<JobKind, JSONSchema>> = {
  'pdf.pages': {
    ...closed({ kind: { const: 'pdf.pages' }, take, signed: SIGNED }),
    required: ['kind', 'take'],
  },
  'pdf.ocr': { ...closed({ kind: { const: 'pdf.ocr' }, languages }), required: ['kind'] },
  'pdf.to_images': closed({ kind: { const: 'pdf.to_images' }, pages, maxEdge }),
  'pdf.compare': closed({ kind: { const: 'pdf.compare' } }),
};
/** What a model is shown: all kinds in one, as most providers take no choice between forms. */
export const OPTIONS: JSONSchema = {
  ...{ type: 'object', required: ['kind'], additionalProperties: false },
  properties: {
    ...{
      kind: { type: 'string', enum: [...KINDS, ...LATER] },
      take,
      signed: SIGNED,
      languages,
      pages,
      maxEdge,
    },
  },
};

export const isLater = (kind: unknown): kind is LaterKind => LATER.some((k) => k === kind);

/** The options of a kind that is built. Everything that does not belong to it is refused. */
export function optionsOf(given: JsonObject, inputs: number): JobOptions {
  const kind = KINDS.find((k) => k === given['kind']);
  if (kind === undefined) throw wrong('there is no such kind of job');
  const fault = argsFault(SCHEMAS[kind], given);
  if (fault !== null) throw wrong(`${kind}: ${fault}`);
  const options = given as unknown as JobOptions;
  const wanted = options.kind === 'pdf.compare' ? 2 : 1;
  if (options.kind !== 'pdf.pages' && inputs !== wanted)
    throw wrong(`${kind} takes ${wanted === 1 ? 'one file' : 'two files, the older one first'}`);
  if (options.kind === 'pdf.pages') {
    const named = new Set(options.take.map((t) => t.input));
    if ([...named].some((n) => n > inputs)) throw wrong(`take names a file that is not in inputs`);
    if (named.size < inputs) throw wrong('a file of inputs is in no part of take');
  }
  return options;
}
const wrong = (what: string): XinuError => new XinuError('invalid_argument', what);
