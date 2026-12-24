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
