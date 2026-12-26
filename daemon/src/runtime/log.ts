import { bytesFor, textTokens } from '../prompt/estimate.ts';
import { headOf } from '../tools/cut.ts';

/** The headings of every notes text, in their order (rule 30). */
export const HEADINGS = [
  'Goal',
  "Owner's constraints",
  'Decisions',
  'Done',
  'Open',
  'Exact identifiers',
  'Not verified',
] as const;
export type Heading = (typeof HEADINGS)[number];
/** Notes as the lines under each heading, oldest first. Lines are added and dropped, and never changed. */
export type Notes = Readonly<Record<Heading, readonly string[]>>;

/** When there is no room, whole lines go, the oldest first, from one heading after the other. */
const DROP: readonly { from: Heading; but: number }[] = [
  { from: 'Done', but: 0 },
  { from: 'Not verified', but: 0 },
  { from: 'Goal', but: 1 },
  { from: 'Open', but: 0 },
  { from: 'Decisions', but: 0 },
  { from: "Owner's constraints", but: 0 },
  { from: 'Exact identifiers', but: 0 },
];
/** What one new line may take, so that none fills the notes alone. */
const LINE_TOKENS = 500;

export const notesOf = (lines: Partial<Notes> = {}): Notes => ({
  ...{ Goal: [], "Owner's constraints": [], Decisions: [], Done: [], Open: [] },
  ...{ 'Exact identifiers': [], 'Not verified': [] },
  ...lines,
});
const mapped = (n: Notes, fn: (lines: readonly string[], h: Heading) => readonly string[]): Notes =>
  notesOf(Object.fromEntries(HEADINGS.map((h) => [h, fn(n[h], h)])));

const plain = (title: string): string => title.toLowerCase().replaceAll('’', "'").replace(/\W+$/, '').trim();
/** Lines that say nothing. */
export const EMPTY = /^\s*(?:[-*]\s*)?(?:none\.?)?\s*$|^\s*```/i;

/** Reads notes back. Text under no heading of ours, or before the first, counts as not verified. */
export function parseNotes(text: string): Notes {
  const found = Object.fromEntries(HEADINGS.map((h) => [h, [] as string[]])) as Record<Heading, string[]>;
  let at: Heading = 'Not verified';
  for (const line of text.split('\n')) {
    const title = /^#{1,6}\s+(.+)$/.exec(line)?.[1];
    const known = title === undefined ? undefined : HEADINGS.find((h) => plain(h) === plain(title));
    if (title !== undefined) at = known ?? 'Not verified';
    if (known === undefined && !EMPTY.test(line)) found[at].push(title ?? line);
  }
  return found;
}

export const lineCount = (n: Notes): number => HEADINGS.reduce((k, h) => k + n[h].length, 0);

/** Empty when there is not one line. */
export const showNotes = (n: Notes): string =>
  HEADINGS.filter((h) => n[h].length > 0)
    .map((h) => [`## ${h}`, ...n[h]].join('\n'))
    .join('\n\n');

/** The earlier lines as they are, and behind them, under each heading, the new ones that do not stand there yet. */
export function withAdded(earlier: Notes, fresh: Notes): Notes {
  const there = new Set(HEADINGS.flatMap((h) => earlier[h].map((l) => l.trim())));
  const isNew = (line: string): boolean => {
    if (there.has(line.trim())) return false;
    there.add(line.trim());
    return true;
  };
  return mapped(fresh, (lines, h) => [...earlier[h], ...lines.map(short).filter(isNew)]);
}
const short = (line: string): string =>
  textTokens(line) <= LINE_TOKENS
    ? line
    : headOf(line, Math.floor((bytesFor(LINE_TOKENS) * line.length) / Buffer.byteLength(line)));

/** Drops whole lines until the notes take at most so many tokens. The newest goal stays in any case. */
export function shortened(n: Notes, tokens: number): Notes {
  let over = Buffer.byteLength(showNotes(n)) - bytesFor(tokens);
  if (over <= 0) return n;
  const gone = new Map<Heading, number>();
  for (const { from, but } of DROP) {
    const lines = n[from];
    let k = 0;
    for (; over > 0 && k < lines.length - but; k++) over -= Buffer.byteLength(lines[k] ?? '') + 1;
    gone.set(from, k);
  }
  return mapped(n, (lines, h) => lines.slice(gone.get(h) ?? 0));
}
