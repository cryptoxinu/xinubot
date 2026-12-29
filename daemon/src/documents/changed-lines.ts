/** Longer texts than this are not held against each other line by line: all between the first and the last change is given. */
const MOST_LINES = 600;

/** The lines that are gone and those that are new, without what stands around them. */
export function changedLines(was: string, now: string): { gone: string[]; added: string[] } {
  const lines = (text: string): string[] =>
    text.split('\n').flatMap((l) => (l.trim() === '' ? [] : [l.trim().replaceAll(/\s+/g, ' ')]));
  const [a, b] = [lines(was), lines(now)];
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  let end = 0;
  while (end < a.length - from && end < b.length - from && a.at(-1 - end) === b.at(-1 - end)) end++;
  const [x, y] = [a.slice(from, a.length - end), b.slice(from, b.length - end)];
  if (x.length > MOST_LINES || y.length > MOST_LINES) return { gone: x, added: y };
  const wide = y.length + 1;
  const most = new Uint16Array((x.length + 1) * wide);
  const at = (i: number, j: number): number => most[i * wide + j] ?? 0;
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      most[i * wide + j] = x[i] === y[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out = { gone: [] as string[], added: [] as string[] };
  for (let [i, j] = [0, 0]; i < x.length || j < y.length;) {
    if (i < x.length && j < y.length && x[i] === y[j]) [i, j] = [i + 1, j + 1];
    else if (i < x.length && (j >= y.length || at(i + 1, j) >= at(i, j + 1))) out.gone.push(x[i++] ?? '');
    else out.added.push(y[j++] ?? '');
  }
  return out;
}
