import { isReserved, isUnsaid } from './conditions.ts';

const SENTENCES = new Intl.Segmenter('en', { granularity: 'sentence' });
/** With the space behind each, so that together they are the text again. */
export const sentencesOf = (text: string): string[] =>
  text.split(/(?<=\n)/).flatMap((line) => [...SENTENCES.segment(line)].map((s) => s.segment));

const NOT = /(?<!\p{L})(?:not|never|no|nothing|cannot|without)(?!\p{L})|n['’]t(?!\p{L})/iu;
/** A question about it asks for nothing, and one that is a wish does. */
const WISH = /^\s*(?:(?:and|so|then|ok|okay|hey|please)[\s,]+)*(?:can|could|would|will) you\b/iu;
const GIVE = '(?:tell|give|send|forward|pass|hand|show|share)';
const THIS =
  '(?:this|that|it|these|those)(?:\\s+(?:message|note|one|too|as it is|word for word|please|now))*(?=\\s*(?:$|[.,;:!?)\\n—–-]))';
const ON = '(?:\\s+(?:on|over|along))?';

/**
 * Whether the owner asks in these words for a message to be passed on as it is to that bot: "tell Post this", "send it to
 * Post", "Tell Post: …" (R-543). To be told to do something with it is no such wish, and neither is one that waits for
 * their word.
 */
export function asksToSendOn(text: string, names: readonly string[]): boolean {
  const bot = `(?:the\\s+)?(?:${names.map((n) => RegExp.escape(n)).join('|')})(?:\\s+bot)?`;
  const start = '(?<!\\p{L})';
  const asks = [
    `${start}${GIVE}${ON}\\s+${bot}\\s+${THIS}`,
    `${start}${GIVE}\\s+(?:this|that|it|these|those)(?:\\s+(?:message|note|one))?${ON}\\s+(?:to|with)\\s+${bot}(?![\\p{L}\\p{N}-])`,
    `${start}let\\s+${bot}\\s+know(?:\\s+(?:about\\s+)?${THIS}|\\s*(?=$|[.!:]))`,
    `${start}${GIVE}\\s+${bot}\\s*:`,
  ].map((x) => new RegExp(x, 'iu'));
  if (isReserved(text)) return false;
  return sentencesOf(text).some((s) => {
    const at = asks.map((x) => s.search(x)).filter((i) => i >= 0);
    const before = s.slice(0, Math.min(...at));
    if (at.length === 0 || NOT.test(before) || isUnsaid(before)) return false;
    return !/\?\s*$/.test(s) || WISH.test(s);
  });
}
