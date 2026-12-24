import { sha256Hex } from '@xinu/proto/signing';
import type { ContentBlock } from '../models/types.ts';
import { IMAGE_TOKENS, bytesFor, textTokens } from '../prompt/estimate.ts';
import { headOf, tailOf } from '../tools/cut.ts';
import { type Entry, type Part, type Span, isText, part, tokensOf } from './history.ts';

/** A text that was cut, to be kept as a file. */
export interface Whole {
  sha256: string;
  bytes: Uint8Array;
}

/**
 * The spans of a text that may be cut. What the owner typed or spoke is in none of them, and neither are their rules for
 * a job and the line that names a file.
 */
function cuttable(p: Part, text: string): readonly Span[] {
  if (p.kind === 'owner') return p.strange ?? [];
  return p.kind === 'file' || p.kind === 'rules' ? [] : [{ start: 0, end: text.length }];
}

/** Of what is left of a text, the part that its beginning gets. */
const HEAD = 0.8;
/** What the line about the cut takes, and the least that a text is cut to. */
const LINE_TOKENS = 60;

function cutTo(text: string, tokens: number, wholes: Whole[]): string {
  if (textTokens(text) <= tokens) return text;
  const bytes = new TextEncoder().encode(text);
  const sha256 = sha256Hex(bytes);
  // By the bytes that this text takes for each character, so that a script with long characters is cut enough.
  const chars = Math.floor((bytesFor(Math.max(0, tokens - LINE_TOKENS)) * text.length) / bytes.length);
  let share = 1;
  for (;;) {
    const head = headOf(text, Math.floor(chars * share * HEAD));
    const tail = tailOf(text, Math.floor(chars * share * (1 - HEAD)));
    const left = text.length - head.length - tail.length;
    const line = `[${left} characters are left out here, as there is no room for them. The whole text is the file ${sha256}.]`;
    const cut = `${head}\n${line}\n${tail}`;
    if (textTokens(cut) <= Math.max(tokens, LINE_TOKENS) || share < 0.05) {
      // Short lines between the owner's words would only grow.
      if (textTokens(cut) >= textTokens(text)) return text;
      wholes.push({ sha256, bytes });
      return cut;
    }
    share *= 0.9;
  }
}

/** Every text and picture, also those inside a result, where nothing is the owner's. */
function over(entries: readonly Entry[], fn: (b: ContentBlock, p: Part) => Part): Entry[] {
  const one = (p: Part): Part => {
    const { block } = p;
    if (block.type !== 'tool_result') return fn(block, p);
    const content = block.content.map((c) => fn(c, part(p.kind, c, p.labels)).block);
    return part(p.kind, { ...block, content }, p.labels);
  };
  return entries.map((e) => ({ ...e, parts: e.parts.map(one) }));
}

/** Cuts the spans of one text to so many tokens each. The spans of what is left say the same as before. */
function cutSpans(p: Part, text: string, each: number, wholes: Whole[]): Part {
  let now = '';
  let at = 0;
  const strange: Span[] = [];
  for (const { start, end } of cuttable(p, text)) {
    now += text.slice(at, start);
    const from = now.length;
    now += cutTo(text.slice(start, end), each, wholes);
    strange.push({ start: from, end: now.length });
    at = end;
  }
  return part(p.kind, { type: 'text', text: now + text.slice(at) }, p.labels, p.strange && strange);
}

/**
 * Makes new input smaller: the largest texts that may be cut are cut to one size, until all together take at most
 * `tokens`. Pictures go first when even short texts would not fit beside them. What is cut names the file that holds
 * the whole. The owner's own words stay, so the result can still be larger.
 */
export function fit(entries: readonly Entry[], tokens: number): { entries: Entry[]; wholes: Whole[] } {
  if (tokensOf(entries) <= tokens) return { entries: [...entries], wholes: [] };
  const texts: number[] = [];
  let pictures = 0;
  let least = 0;
  over(entries, (b, p) => {
    if (b.type === 'image') pictures += 1;
    if (!isText(b)) return p;
    const sizes = cuttable(p, b.text).map((s) => textTokens(b.text.slice(s.start, s.end)));
    texts.push(...sizes);
    least += textTokens(b.text) - sizes.reduce((n, t) => n + t - Math.min(t, 2 * LINE_TOKENS), 0);
    return p;
  });
  const room = Math.max(0, Math.min(pictures, Math.floor((tokens - least) / IMAGE_TOKENS)));
  let seen = 0;
  const some = over(entries, (b, p) => {
    if (b.type !== 'image' || ++seen <= room) return p;
    const text = `[A picture is left out here, as there is no room for it. It is the file ${b.blob}.]`;
    return part(p.kind, { type: 'text', text }, p.labels);
  });
  const cut = (each: number): { entries: Entry[]; wholes: Whole[] } => {
    const wholes: Whole[] = [];
    return {
      entries: over(some, (b, p) => (isText(b) ? cutSpans(p, b.text, each, wholes) : p)),
      wholes,
    };
  };
  let [low, high] = [LINE_TOKENS, Math.max(LINE_TOKENS, ...texts)];
  while (high - low > 16) {
    const middle = Math.floor((low + high) / 2);
    if (tokensOf(cut(middle).entries) <= tokens) low = middle;
    else high = middle;
  }
  return cut(low);
}

/** What the entries take at the very least, with everything cut that may be. */
export const leastTokens = (entries: readonly Entry[]): number => tokensOf(fit(entries, 0).entries);
