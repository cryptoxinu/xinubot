import { sha256Hex } from '@xinu/proto/signing';
import type { CanonicalMessage, ContentBlock } from '../models/types.ts';
import { IMAGE_TOKENS, bytesFor, messageTokens, textTokens } from '../prompt/estimate.ts';
import { headOf, tailOf } from '../tools/cut.ts';

/** A text that was cut, to be kept as a file. */
export interface Whole {
  sha256: string;
  bytes: Uint8Array;
}
/** Of what is left of a text, the part that its beginning gets. */
const HEAD = 0.8;
/** What the line about the cut takes, and the least that a text is cut to. */
const LINE_TOKENS = 60;

function cutTo(text: string, tokens: number, wholes: Whole[]): string {
  if (textTokens(text) <= tokens) return text;
  const bytes = new TextEncoder().encode(text);
  const sha256 = sha256Hex(bytes);
  wholes.push({ sha256, bytes });
  // By the bytes that this text takes for each character, so that a script with long characters is cut enough.
  const chars = Math.floor((bytesFor(Math.max(0, tokens - LINE_TOKENS)) * text.length) / bytes.length);
  let share = 1;
  for (;;) {
    const head = headOf(text, Math.floor(chars * share * HEAD));
    const tail = tailOf(text, Math.floor(chars * share * (1 - HEAD)));
    const left = text.length - head.length - tail.length;
    const line = `[${left} characters are left out here, as there is no room for them. The whole text is the file ${sha256}.]`;
    const cut = `${head}\n${line}\n${tail}`;
    if (textTokens(cut) <= Math.max(tokens, LINE_TOKENS) || share < 0.05) return cut;
    share *= 0.9;
  }
}

const each = (content: readonly ContentBlock[], fn: (b: ContentBlock) => ContentBlock): ContentBlock[] =>
  content.map((b) => fn(b.type === 'tool_result' ? { ...b, content: each(b.content, fn) } : b));
const over = (
  messages: readonly CanonicalMessage[],
  fn: (b: ContentBlock) => ContentBlock,
): CanonicalMessage[] => messages.map((m) => ({ ...m, content: each(m.content, fn) }));

/**
 * Makes new input small enough: the largest texts are cut to one size, until all together take at most `tokens`.
 * Pictures go first when even short texts would not fit beside them. What is cut names the file that holds the whole.
 */
export function fit(
  messages: readonly CanonicalMessage[],
  tokens: number,
): { messages: CanonicalMessage[]; wholes: Whole[] } {
  if (messageTokens(messages) <= tokens) return { messages: [...messages], wholes: [] };
  const texts: number[] = [];
  let pictures = 0;
  over(messages, (b) => {
    if (b.type === 'text') texts.push(textTokens(b.text));
    if (b.type === 'image') pictures += 1;
    return b;
  });
  const least = texts.reduce((n, t) => n + Math.min(t, 2 * LINE_TOKENS), 0);
  const room = Math.max(0, Math.min(pictures, Math.floor((tokens - least) / IMAGE_TOKENS)));
  let seen = 0;
  const some = over(messages, (b) =>
    b.type === 'image' && ++seen > room
      ? {
          type: 'text',
          text: `[A picture is left out here, as there is no room for it. It is the file ${b.blob}.]`,
        }
      : b,
  );
  const cut = (each: number): { messages: CanonicalMessage[]; wholes: Whole[] } => {
    const wholes: Whole[] = [];
    const cutMessages = over(some, (b) =>
      b.type === 'text' ? { ...b, text: cutTo(b.text, each, wholes) } : b,
    );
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

/** For models that read no pictures: a line stands in place of each. */
export const withoutPictures = (messages: readonly CanonicalMessage[]): CanonicalMessage[] =>
  over(messages, (b) =>
    b.type === 'image' ? { type: 'text', text: '[This model cannot see the picture.]' } : b,
  );
