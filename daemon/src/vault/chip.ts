import type { Json, JsonObject, MessageBlock, VaultChip, VaultHint } from '@xinu/proto';
import { put } from '../redact/edits.ts';
import { secretsIn } from '../redact/pattern-redactor.ts';
import type { SqlDriver } from '../store/index.ts';
import { type Kind, KINDS } from './kinds.ts';
import { atMost } from './text.ts';

export type TextBlock = Extract<MessageBlock, { type: 'text' }>;
export type TextRange = NonNullable<TextBlock['ranges']>[number];
type Reader = Pick<SqlDriver, 'prepare'>;

/** What stands where an item was that is there no more. */
export const REMOVED = '[vault: removed]';
/** What a device reads in the place of an item that is kept from it. */
export const PRIVATE = '[vault: private]';
const LONGEST = 80;

/** A name as it may stand in a stand-in: on one line, without its brackets, and nothing that reads as a secret. */
export function nameFor(kind: Kind, words: string): string {
  const line = words
    .replace(/[\][\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const plain = atMost(line, LONGEST).trim();
  return plain === '' || secretsIn(plain).length > 0 ? KINDS[kind].title : plain;
}

/** So the bot can ask where the password ends, before it tries it or after it failed: sooner, or behind it. */
const DOUBTFUL = ', end in doubt';
/** For the reader, to which the doubt says nothing: it has taken those words for the value. */
export const withoutDoubt = (text: string): string => text.replaceAll(`${DOUBTFUL}]`, ']');
/** What a model and a list may see in the place of a value: `[vault: Visa ending 1111]`. */
export function standIn(kind: Kind, title: string, hint: VaultHint): string {
  const { user, ending, doubtful } = hint;
  const name = nameFor(kind, title);
  const words = [
    `${name}${user === undefined ? '' : `, ${user.replace(/[\][\s]+/g, ' ')}`}`,
    ...(ending === undefined ? [] : [`ending ${ending.replace(/[\][\s]/g, '')}`]),
  ].join(' ');
  const doubt = doubtful === true ? DOUBTFUL : '';
  return `[vault: ${secretsIn(words).length > 0 ? name : words}${doubt}]`;
}

/** The stand-ins of an item in a text, in their order. */
export const placesOf = (ranges: readonly TextRange[], item: string): TextRange[] =>
  ranges.filter((r) => r.kind === 'vault' && r.item === item).sort((a, b) => a.start - b.start);

/** Text in which the stand-ins of the item say no more that its end is in doubt, as the owner has said where it is. */
export function settledIn(
  text: string,
  ranges: readonly TextRange[],
  item: string,
): { text: string; ranges: TextRange[] } {
  const its = placesOf(ranges, item);
  const done = put(
    text,
    its.map(({ start, end }) => ({ start, end, text: withoutDoubt(text.slice(start, end)) })),
    ranges.filter((r) => !its.includes(r)),
  );
  const own = done.places.map((p, n): TextRange => ({ ...its[n], ...p, kind: 'vault', item }));
  return { text: done.text, ranges: [...done.ranges, ...own].sort((a, b) => a.start - b.start) };
}

/** Text with the item's stand-ins replaced: by the owner's own words, or by the marker that the item is gone. */
export function without(
  text: string,
  ranges: readonly TextRange[],
  item: string,
  words: 'removed' | ((n: number) => string),
): { text: string; ranges: TextRange[]; count: number } {
  const its = placesOf(ranges, item);
  const said = its.map((_, n) => (words === 'removed' ? REMOVED : words(n)));
  const done = put(
    text,
    its.map(({ start, end }, n) => ({ start, end, text: said[n] ?? '' })),
    ranges.filter((r) => !its.includes(r)),
  );
  const kind = words === 'removed' ? 'vault' : 'kept_plain';
  const own = done.places.filter((p) => p.end > p.start).map((p): TextRange => ({ ...p, kind }));
  return {
    text: done.text,
    ranges: [...done.ranges, ...own].sort((a, b) => a.start - b.start),
    count: its.length,
  };
}

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A stored value, of a row or of an event, from which an item is gone: its stand-ins are markers, and its title and hint
 * are nowhere. The form stays the one that clients read.
 */
export function forgotten(v: Json, item: string): Json {
  if (Array.isArray(v)) return v.map((x) => forgotten(x, item));
  if (!isObject(v)) return v;
  const out: JsonObject = {};
  for (const [name, inner] of Object.entries(v)) {
    if (name === 'chips' && Array.isArray(inner))
      out[name] = inner.filter((c) => !isObject(c) || c['item'] !== item);
    else if ((name === 'chip' || name === 'saved') && isObject(inner) && inner['item'] === item)
      out[name] = { ...inner, title: 'removed', hint: {} };
    else out[name] = forgotten(inner, item);
  }
  for (const [text, ranges] of RANGED) {
    if (typeof v[text] !== 'string' || !Array.isArray(v[ranges])) continue;
    const done = without(v[text], v[ranges] as unknown as TextRange[], item, 'removed');
    if (done.count > 0) Object.assign(out, { [text]: done.text, [ranges]: done.ranges });
  }
  // An event that says where the item stood says it no more.
  if (isObject(v['range']) && v['range']['item'] === item) delete out['range'];
  return out;
}
/** A text and the field with the ranges into it, in a block and in the answer to a question. */
const RANGED = [
  ['text', 'ranges'],
  ['answer', 'answerRanges'],
] as const;

const chipOf = (r: Record<string, unknown>): VaultChip => ({
  ...{ item: String(r['id']), kind: r['kind'] as Kind, title: String(r['title']) },
  hint: JSON.parse(String(r['hint'])) as VaultHint,
});

/** An item as its chip shows it; null when it is gone. */
export function chip(r: Reader, item: string): VaultChip | null {
  const row = r
    .prepare("SELECT id, kind, title, hint FROM vault_items WHERE id = ? AND state <> 'removed'")
    .get([item]);
  return row === undefined ? null : chipOf(row);
}

/** The chips of a message, each once, as its items are now. */
export function chipsIn(r: Reader, blocks: readonly MessageBlock[]): VaultChip[] {
  const items = blocks.flatMap((b) =>
    b.type === 'text' ? (b.ranges ?? []).flatMap((x) => (x.kind === 'vault' ? (x.item ?? []) : [])) : [],
  );
  return [...new Set(items)].flatMap((item) => chip(r, item) ?? []);
}

/** Older messages copied the chip's name into the stand-in and the line above a vault receipt.
 * Keep the surrounding words and move their ranges with them. */
export function visibleBlocks(
  blocks: MessageBlock[],
  shows: (item: string, source?: string) => boolean,
): MessageBlock[] {
  const hiddenReceipt = (b: MessageBlock | undefined): boolean =>
    b?.type === 'receipt' &&
    (b.change === 'replaced' || b.change === 'offered') &&
    b.item !== undefined &&
    !shows(b.item, b.messageId ?? b.cardId);
  return blocks.map((block, i): MessageBlock => {
    if (block.type === 'receipt' && hiddenReceipt(block))
      return { type: 'receipt', change: block.change, lines: [] };
    if (block.type !== 'text') return block;
    if (hiddenReceipt(blocks[i + 1])) return { type: 'text', text: PRIVATE };
    if (block.ranges === undefined) return block;
    const hidden = new Set(
      block.ranges.filter((r) => r.kind === 'vault' && r.item !== undefined && !shows(r.item)),
    );
    if (hidden.size === 0) return block;
    const done = put(
      block.text,
      [...hidden].map(({ start, end }) => ({ start, end, text: PRIVATE })),
      block.ranges.filter((r) => !hidden.has(r)),
    );
    const own = done.places.map((p): TextRange => ({ ...p, kind: 'vault' }));
    return { ...block, text: done.text, ranges: [...done.ranges, ...own].sort((a, b) => a.start - b.start) };
  });
}
