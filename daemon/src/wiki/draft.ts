import type { JsonObject, WikiPageKind } from '@xinu/proto';
import type { Redactor } from '../ports.ts';
import { type Sent, checkedLine } from './checks.ts';
import type { AddedLine } from './publish.ts';
import { type Line, MOST_LINE, MOST_SOURCES, type PageDraft, SECTIONS } from './types.ts';

const text = { type: 'string' };
const object = (properties: JsonObject, required: string[]): JsonObject => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
/** What a model answers with. The lengths are checked by code, as not every provider holds to them. */
export const draftSchema = (kind: WikiPageKind): JsonObject =>
  object(
    {
      add: {
        type: 'array',
        items: object(
          {
            section: { type: 'string', enum: [...SECTIONS[kind]] },
            text: { ...text, description: `One plain sentence of at most ${MOST_LINE} characters.` },
            sources: { type: 'array', items: text, description: `1 to ${MOST_SOURCES} ids of sources.` },
            against: {
              type: ['string', 'null'],
              description: 'The id of the line of the owner that this source disagrees with, else null.',
            },
          },
          ['section', 'text', 'sources', 'against'],
        ),
      },
      drop: {
        type: 'array',
        items: object({ line: text, by: { type: 'integer' } }, ['line', 'by']),
      },
    },
    ['add', 'drop'],
  );

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Null: this is no draft, and nothing of it is taken. */
export function draftIn(said: string): PageDraft | null {
  let value: unknown;
  try {
    value = JSON.parse(said);
  } catch {
    return null;
  }
  if (!isObject(value) || !Array.isArray(value['add']) || !Array.isArray(value['drop'])) return null;
  const add = (value['add'] as unknown[]).flatMap((x) => {
    if (!isObject(x) || typeof x['section'] !== 'string' || typeof x['text'] !== 'string') return [];
    const { sources, against } = x;
    if (!Array.isArray(sources) || !sources.every((s) => typeof s === 'string')) return [];
    if (against !== undefined && against !== null && typeof against !== 'string') return [];
    return [{ section: x['section'], text: x['text'], sources, against: against ?? null }];
  });
  const drop = (value['drop'] as unknown[]).flatMap((x) =>
    isObject(x) && typeof x['line'] === 'string' && Number.isInteger(x['by'])
      ? [{ line: x['line'], by: Number(x['by']) }]
      : [],
  );
  // The numbers of `drop` count the lines of `add`, so with one of those missing they mean nothing.
  return add.length === value['add'].length && drop.length === value['drop'].length ? { add, drop } : null;
}

/** Of a small page a third is less than one line, and it could never change. */
const LEAST_DROPS = 2;
export interface Judged {
  add: AddedLine[];
  /** So many lines and drops were left out. */
  refused: number;
}
/** What of a draft may be written (rules 11 to 13). Null: it takes away more than a draft may, so nothing of it counts. */
export function judged(
  redactor: Pick<Redactor, 'redact'>,
  kind: WikiPageKind,
  draft: PageDraft,
  there: readonly Line[],
  sent: Sent,
): Judged | null {
  const owners = new Set(there.filter((l) => l.byOwner).map((l) => l.id));
  const own = new Set(there.filter((l) => !l.byOwner).map((l) => l.id));
  const added = draft.add.map((line) => checkedLine(redactor, kind, line, sent, owners));
  const drops = draft.drop.filter(
    (d, i, all) =>
      own.has(d.line) && (added[d.by] ?? null) !== null && all.findIndex((x) => x.line === d.line) === i,
  );
  if (drops.length > Math.max(LEAST_DROPS, Math.floor(own.size / 3))) return null;
  const add = added.flatMap((line, i) =>
    line === null ? [] : [{ ...line, drops: drops.filter((d) => d.by === i).map((d) => d.line) }],
  );
  return { add, refused: draft.add.length - add.length + draft.drop.length - drops.length };
}
