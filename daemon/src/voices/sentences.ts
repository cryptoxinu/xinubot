import { wordsOf } from './normalise.ts';

/** Ends no sentence. */
const SHORT =
  /(?:\b(?:mr|mrs|ms|dr|prof|st|vs|etc|e\.g|i\.e|a\.m|p\.m|approx|no|nr|z\.b|sr|jr|inc|ltd)|\b\p{L})\.$/iu;
const END = /[.!?…]+["')\]]*(?=\s|$)/gu;

export interface Sentence {
  text: string;
  /** Where it begins in what was given. */
  from: number;
}

/** The sentences of a text. The end of a line ends one too, as an item of a list or a message without a full stop does. */
export function sentencesOf(text: string): Sentence[] {
  const found: Sentence[] = [];
  let start = 0;
  for (const line of text.split('\n')) {
    let from = 0;
    const add = (to: number): void => {
      const part = line.slice(from, to);
      const lead = /^\s*(?:[-*•]\s+|\d+[.)]\s+)?/u.exec(part)?.[0].length ?? 0;
      if (wordsOf(part.slice(lead)).length > 0)
        found.push({ text: part.slice(lead).trimEnd(), from: start + from + lead });
      from = to;
    };
    for (const m of line.matchAll(END)) {
      const to = m.index + m[0].length;
      if (m[0] === '.' && SHORT.test(line.slice(from, to)) && to < line.length) continue;
      add(to);
    }
    if (from < line.length) add(line.length);
    start += line.length + 1;
  }
  return found;
}
