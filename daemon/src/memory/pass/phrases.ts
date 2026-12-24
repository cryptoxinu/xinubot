import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { type Sentence, sentencesOf } from './own-words.ts';

export type PhraseClass =
  'fact' | 'correction' | 'standing' | 'task' | 'forget' | 'only_you' | 'everyone' | 'both_spaces';
export interface Phrase {
  class: PhraseClass;
  /** The sentence in which it stands. */
  sentence: Sentence;
  /** What the sentence says beside it. */
  rest: string;
}

const plainQuotes = (s: string): string => s.replace(/[’‘]/g, "'");
const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
const pattern = (phrase: string, start = false): RegExp => {
  const words = plainQuotes(phrase)
    .split(' ')
    .map((w) => (w === '*' ? '[^\\s,;.!?]+(?: [^\\s,;.!?]+){0,5}' : escaped(w)))
    .join('\\s+');
  const end = phrase.endsWith(':') ? '' : "(?![\\p{L}\\p{N}'])";
  return new RegExp(`${start ? '^\\W*' : "(?<![\\p{L}\\p{N}'])"}${words}${end}`, 'iu');
};

const WRITTEN = parse(readFileSync(join(import.meta.dirname, 'triggers.yaml'), 'utf8')) as Record<
  PhraseClass | 'after_bot',
  string[]
>;
const { after_bot: afterBot, ...anywhere } = WRITTEN;
const ANYWHERE = Object.entries(anywhere).map(([name, phrases]) => ({
  class: name as PhraseClass,
  patterns: phrases.map((p) => pattern(p)),
}));
const AFTER_BOT = afterBot.map((p) => pattern(p, true));

/** The phrases in the owner's own words, sentence by sentence. */
export function phrasesIn(words: string, o: { answersBot: boolean }): Phrase[] {
  return sentencesOf(words).flatMap((sentence, n) => {
    const text = plainQuotes(sentence.text);
    const found = (patterns: readonly RegExp[], name: PhraseClass): Phrase[] => {
      const hit = patterns.find((p) => p.test(text));
      return hit === undefined ? [] : [{ class: name, sentence, rest: text.replace(hit, ' ').trim() }];
    };
    const all = ANYWHERE.flatMap((c) => found(c.patterns, c.class));
    const answers =
      n === 0 && o.answersBot && !all.some((p) => p.class === 'correction')
        ? found(AFTER_BOT, 'correction')
        : [];
    return [...all, ...answers];
  });
}
