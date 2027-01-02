import { sentencesOf } from './sentences.ts';
import { plain, wordsOf } from './normalise.ts';

/** Beyond this the words are compared in the place of the letters, so that no edit holds up the daemon. */
const MOST_LETTERS = 5_000;

/** How many letters, or words, must change to make one of the other. */
function distance<T>(a: readonly T[], b: readonly T[]): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  a.forEach((x, i) => {
    const next = [i + 1];
    b.forEach((y, j) =>
      next.push(Math.min((row[j + 1] ?? 0) + 1, (next[j] ?? 0) + 1, (row[j] ?? 0) + (x === y ? 0 : 1))),
    );
    row = next;
  });
  return row[b.length] ?? 0;
}
/** The share of a text that an edit changed: 0 is nothing, and more than 1 is possible when it grew. */
export function changedShare(before: string, after: string): number {
  if (before === after) return 0;
  const byWord = Math.max(before.length, after.length) > MOST_LETTERS;
  const [a, b] = byWord ? [before.split(/\s+/), after.split(/\s+/)] : [[...before], [...after]];
  return distance(a, b) / Math.max(1, a.length);
}

/** Which words begin anew, behind a comma, the end of a sentence or that of a line. */
function begins(text: string, words: readonly string[]): boolean[] {
  let from = 0;
  return words.map((w) => {
    const at = text.indexOf(w, from);
    const isNew = /[.,;:!?…\n]/u.test(text.slice(from, at));
    from = at + w.length;
    return isNew;
  });
}
/** Runs of words that are in the first text and not in the second, at the places where they were taken out. */
export function removedRuns(before: string, after: string): string[][] {
  const [a, b] = [wordsOf(before), wordsOf(after)];
  const anew = begins(before, a);
  const [x, y] = [a.map(plain), b.map(plain)];
  if (a.length * b.length > 1_000_000) return [];
  const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      const [here, below] = [common[i], common[i + 1]];
      if (here !== undefined && below !== undefined)
        here[j] = x[i] === y[j] ? (below[j + 1] ?? 0) + 1 : Math.max(below[j] ?? 0, here[j + 1] ?? 0);
    }
  const runs: string[][] = [];
  let run: string[] = [];
  const end = (): void => {
    if (run.length > 0) runs.push(run);
    run = [];
  };
  for (let [i, j] = [0, 0]; i < a.length;) {
    if (j < b.length && x[i] === y[j]) {
      end();
      i++;
      j++;
    } else if (j < b.length && (common[i]?.[j + 1] ?? 0) > (common[i + 1]?.[j] ?? 0)) j++;
    else {
      // Two clauses are not one phrase.
      if (anew[i] === true) end();
      run.push(a[i++] ?? '');
    }
  }
  end();
  return runs;
}

/** The sentences that only one of the two has: what was there, and what stands there now. */
export function changedSentences(before: string, after: string): { was: string[]; is: string[] } {
  const [a, b] = [before, after].map((t) => sentencesOf(t).map((s) => s.text)) as [string[], string[]];
  const only = (from: string[], other: string[]): string[] => {
    const there = new Set(other.map((s) => s.trim()));
    return from.filter((s) => !there.has(s.trim()));
  };
  return { was: only(a, b), is: only(b, a) };
}
