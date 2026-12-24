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
