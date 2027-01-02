const SENTENCES = new Intl.Segmenter('en', { granularity: 'sentence' });
/** With the space behind each, so that together they are the text again. */
export const sentencesOf = (text: string): string[] =>
  text.split(/(?<=\n)/).flatMap((line) => [...SENTENCES.segment(line)].map((s) => s.segment));
