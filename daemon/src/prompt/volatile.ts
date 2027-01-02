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

export interface VolatileText {
  /** `rules`: the task block, which is never shortened and never given to who writes the notes of a compaction. */
  kind: 'volatile' | 'rules';
  text: string;
}
/** What changes from run to run and stands before the input: the time, the rules for this job, what is recalled. */
export function volatileTexts(o: {
  now: string;
  task: string;
  mandate?: string;
  skills?: string;
  recall: string;
  openLoops: string;
  capture?: string;
  house?: string;
  meeting?: string;
  ways?: string;
  accounts?: string;
}): VolatileText[] {
  const part = (title: string, text: string): string[] =>
    text.trim() === '' ? [] : ['', `${title}:`, text.trim()];
  const head = `${NOTES}, for this message only.`;
  const more = [
    ...part('Your mandate', o.mandate ?? ''),
    ...part('Your skills', o.skills ?? ''),
    ...part('Remembered, and perhaps of use', o.recall),
    ...part('How the owner decides', o.ways ?? ''),
    ...part('Still open', o.openLoops),
    ...part('Writing down what they tell of', o.capture ?? ''),
    ...part('About the things of this maker', o.house ?? ''),
    ...part('A meeting', o.meeting ?? ''),
    ...part('What the accounts of your models have left', o.accounts ?? ''),
  ];
  const task = o.task.trim();
  if (task === '') return [{ kind: 'volatile', text: [head, o.now, ...more].join('\n') }];
  return [
    { kind: 'volatile', text: `${head}\n${o.now}` },
    { kind: 'rules', text: `${NOTES}, the task block. The rules of the owner for this job:\n${task}` },
    ...(more.length === 0 ? [] : [{ kind: 'volatile' as const, text: [head, ...more].join('\n') }]),
  ];
}
