import type { CanonicalMessage } from '../models/types.ts';
import { textTokens } from './estimate.ts';

/** The first words of every text that code puts among the messages. `harness.md` tells the model what they mean. */
export const NOTES = 'Notes from Xinu Bot';

/** `Now: 2026-12-23 14:05, Wednesday, Europe/Vienna`, the same in every locale. */
export function clockLine(at: number, zone: string): string {
  const now = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  const day = WEEKDAYS[now.dayOfWeek - 1] ?? '';
  const two = (n: number): string => String(n).padStart(2, '0');
  return `Now: ${now.toPlainDate().toString()} ${two(now.hour)}:${two(now.minute)}, ${day}, ${zone}`;
}
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** What changes from run to run, in one text that stands before the input. */
export function volatileBlock(o: { now: string; recall: string; openLoops: string }): string {
  const part = (title: string, text: string): string[] =>
    text.trim() === '' ? [] : ['', `${title}:`, text.trim()];
  return [
    `${NOTES}, for this message only.`,
    o.now,
    ...part('Remembered, and perhaps of use', o.recall),
    ...part('Still open', o.openLoops),
  ].join('\n');
}

const isVolatile = (text: string): boolean => text.startsWith(`${NOTES}, for this message only.\n`);

/** The input of a step as it is sent: the volatile text comes after any results and before the owner's words. */
export function withVolatile(input: readonly CanonicalMessage[], volatile: string): CanonicalMessage[] {
  if (volatile === '') return [...input];
  const [first, ...rest] = input;
  const block = { type: 'text', text: volatile } as const;
  if (first === undefined) return [{ role: 'user', content: [block] }];
  const at = first.content.findLastIndex((b) => b.type === 'tool_result') + 1;
  return [{ ...first, content: [...first.content.slice(0, at), block, ...first.content.slice(at)] }, ...rest];
}

/** The first message of each run has one. */
export const hasVolatile = (m: CanonicalMessage): boolean =>
  m.content.some((b) => b.type === 'text' && isVolatile(b.text));

/** What the volatile texts in these messages take. The thresholds of a compaction leave them out. */
export const volatileTokens = (messages: readonly CanonicalMessage[]): number =>
  messages.reduce(
    (n, m) =>
      n +
      m.content.reduce((k, b) => (b.type === 'text' && isVolatile(b.text) ? k + textTokens(b.text) : k), 0),
    0,
  );
