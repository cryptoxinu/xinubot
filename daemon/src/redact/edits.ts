import type { RedactEdit } from '../ports.ts';

/** Moves an offset of the old text into the new one. One inside a removed part goes to that end of the placeholder. */
export function moveOffset(offset: number, edits: readonly RedactEdit[], side: 'start' | 'end'): number {
  let shift = 0;
  for (const e of edits) {
    if (offset >= e.end && !(offset === e.end && e.start === e.end)) shift += e.length - (e.end - e.start);
    else if (offset > e.start) return e.start + shift + (side === 'end' ? e.length : 0);
    else break;
  }
  return offset + shift;
}

/** Text with other words in some places. What pointed into it points at the same things afterwards. */
export function put<R extends { start: number; end: number }>(
  text: string,
  puts: readonly { start: number; end: number; text: string }[],
  ranges: readonly R[],
): { text: string; ranges: R[]; places: { start: number; end: number }[] } {
  const edits: RedactEdit[] = [];
  const places: { start: number; end: number }[] = [];
  let out = '';
  let at = 0;
  for (const p of [...puts].sort((a, b) => a.start - b.start)) {
    out += text.slice(at, p.start);
    places.push({ start: out.length, end: out.length + p.text.length });
    out += p.text;
    at = p.end;
    edits.push({ start: p.start, end: p.end, length: p.text.length });
  }
  const moved = ranges.map((r) => ({
    ...r,
    ...{ start: moveOffset(r.start, edits, 'start'), end: moveOffset(r.end, edits, 'end') },
  }));
  return { text: out + text.slice(at), ranges: moved, places };
}

/** A word with the space behind it, as a space by itself is found in every value. A stand-in is one word. */
const WORD = /^\s+|(?:\[(?:vault|removed): [^\][\n]*\]|\S)+\s*/g;
/** For more than so many pairs of words the changed part counts as one edit. */
const MOST_PAIRS = 4_000_000;
const wordsIn = (text: string): string[] => [...text.matchAll(WORD)].map(([w]) => w);
/** What was put into a text, word by word, for whoever has only the two texts. */
export function editsBetween(before: string, after: string): RedactEdit[] {
  const [a, b] = [wordsIn(before), wordsIn(after)];
  const least = Math.min(a.length, b.length);
  let lead = 0;
  while (lead < least && a[lead] === b[lead]) lead++;
  let tail = 0;
  while (tail < least - lead && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const [x, y] = [a.slice(lead, a.length - tail), b.slice(lead, b.length - tail)];
  const isLong = x.length * y.length > MOST_PAIRS;
  /** How many words are the same from here on. */
  const same = isLong ? [] : x.concat('').map(() => new Uint32Array(y.length + 1));
  const at = (i: number, j: number): number => same[i]?.[j] ?? 0;
  for (let i = same.length - 2; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      same[i]![j] = x[i] === y[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const edits: RedactEdit[] = [];
  let start = a.slice(0, lead).join('').length;
  let [end, length, i, j] = [start, 0, 0, 0];
  /** So far the new text has been read. */
  let read = start;
  const add = (): void => {
    const [old, now] = [before.slice(start, end), after.slice(read - length, read)];
    const shorter = Math.min(old.length, now.length);
    // The signs and the space around a value stay what they were.
    let [first, last] = [0, 0];
    while (first < shorter && old[first] === now[first]) first++;
    while (last < shorter - first && old.at(-1 - last) === now.at(-1 - last)) last++;
    if (old !== now) edits.push({ start: start + first, end: end - last, length: length - first - last });
  };
  while (i < x.length || j < y.length) {
    if (!isLong && i < x.length && j < y.length && x[i] === y[j]) {
      add();
      end += x[i]!.length;
      read += x[i]!.length;
      [start, length, i, j] = [end, 0, i + 1, j + 1];
    } else if (j >= y.length || (i < x.length && at(i + 1, j) >= at(i, j + 1))) end += x[i++]!.length;
    else {
      length += y[j]!.length;
      read += y[j++]!.length;
    }
  }
  add();
  return edits;
}
