import { sha256Hex } from '@xinu/proto/signing';
import type { CanonicalMessage, ContentBlock } from '../models/types.ts';
import { IMAGE_TOKENS, bytesFor, messageTokens, textTokens } from '../prompt/estimate.ts';
import { headOf, tailOf } from '../tools/cut.ts';

/** A text that was cut, to be kept as a file. */
export interface Whole {
  sha256: string;
  bytes: Uint8Array;
}
/** A part of a text, in UTF-16 units. */
export interface Span {
  start: number;
  end: number;
}
/** The parts of a text among the messages that may be cut. What the owner typed or spoke is in none of them. */
export type Cuttable = (text: string) => readonly Span[];
const all: Cuttable = (text) => [{ start: 0, end: text.length }];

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

/** Every text and picture. `cuttable` counts only for texts beside a result, as nothing in a result is the owner's. */
const over = (
  messages: readonly CanonicalMessage[],
  cuttable: Cuttable,
  fn: (b: ContentBlock, cuttable: Cuttable) => ContentBlock,
): CanonicalMessage[] =>
  messages.map((m) => ({
    ...m,
    content: m.content.map((b) =>
      b.type === 'tool_result' ? { ...b, content: b.content.map((c) => fn(c, all)) } : fn(b, cuttable),
    ),
  }));

/**
 * Makes new input smaller: the largest texts that may be cut are cut to one size, until all together take at most
 * `tokens`. Pictures go first when even short texts would not fit beside them. What is cut names the file that holds
 * the whole. The owner's own words stay, so the result can still be larger.
 */
export function fit(
  messages: readonly CanonicalMessage[],
  tokens: number,
  cuttable: Cuttable = all,
): { messages: CanonicalMessage[]; wholes: Whole[] } {
  if (messageTokens(messages) <= tokens) return { messages: [...messages], wholes: [] };
  const texts: number[] = [];
  let pictures = 0;
  let least = 0;
  over(messages, cuttable, (b, may) => {
    if (b.type === 'image') pictures += 1;
    if (b.type !== 'text') return b;
    const sizes = may(b.text).map((s) => textTokens(b.text.slice(s.start, s.end)));
    texts.push(...sizes);
    least += textTokens(b.text) - sizes.reduce((n, t) => n + t - Math.min(t, 2 * LINE_TOKENS), 0);
    return b;
  });
  const room = Math.max(0, Math.min(pictures, Math.floor((tokens - least) / IMAGE_TOKENS)));
  let seen = 0;
  const some = over(messages, cuttable, (b) =>
    b.type === 'image' && ++seen > room
      ? {
          type: 'text',
          text: `[A picture is left out here, as there is no room for it. It is the file ${b.blob}.]`,
        }
      : b,
  );
  const cut = (each: number): { messages: CanonicalMessage[]; wholes: Whole[] } => {
    const wholes: Whole[] = [];
    const cutMessages = over(some, cuttable, (b, may) => {
      if (b.type !== 'text') return b;
      let text = '';
      let at = 0;
      for (const { start, end } of may(b.text)) {
        text += b.text.slice(at, start) + cutTo(b.text.slice(start, end), each, wholes);
        at = end;
      }
      return { ...b, text: text + b.text.slice(at) };
    });
    return { messages: cutMessages, wholes };
  };
  let [low, high] = [LINE_TOKENS, Math.max(LINE_TOKENS, ...texts)];
  while (high - low > 16) {
    const middle = Math.floor((low + high) / 2);
    if (messageTokens(cut(middle).messages) <= tokens) low = middle;
    else high = middle;
  }
  return cut(low);
}

/** What the messages take at the very least, with everything cut that may be. */
export const leastTokens = (messages: readonly CanonicalMessage[], cuttable: Cuttable): number =>
  messageTokens(fit(messages, 0, cuttable).messages);
