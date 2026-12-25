import type { Found } from './kinds.ts';

/** How a sentence, or a part of it after a comma, begins when it asks something or asks for something. */
const ASKS =
  /(?:^|[,;:–—]\s+)(?:(?:please|and|now|also|ok|okay|hey|hi|so)[ ,]+)*(?:(?:can|could|would|will|did|do|does|is|was|isn['’]t|wasn['’]t|are|were|have|has|had|should|shall|am|kannst|könntest|würdest|ist|war|hast|habe|puedes|podrías|es|era|peux|pourrais|est|était)(?![\p{L}'’])|what(?:['’]s| is| was)(?!\p{L}))|(?<!\p{L})(?:can|could|would|will) (?:you|we|i)(?!\p{L})/iu;
const SENTENCE_END = /[.!?]\s|\n/g;
const FEWEST = 3;

/**
 * "Can you change my password for point.me to ...?": the mark ends the question and is no sign of the password. In any
 * other sentence it stays, as passwords do end so, and in quotation marks it is one of what they hold.
 */
export function withoutMark(text: string, f: Found): Found {
  const isLast = text[f.end - 1] === '?' && /^(?:\s|$)/.test(text.slice(f.end, f.end + 1));
  if (!isLast || f.end - 1 - f.start < FEWEST) return f;
  const before = text.slice(0, f.start);
  const from = Math.max(0, ...[...before.matchAll(SENTENCE_END)].map((m) => m.index + m[0].length));
  return ASKS.test(before.slice(from).trimStart()) ? { ...f, end: f.end - 1 } : f;
}
