import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { UNSPACED } from '../tombstones.ts';
import { type Sentence, clausesOf, sentencesOf } from './own-words.ts';

export type PhraseClass =
  | 'fact'
  | 'correction'
  | 'newer'
  | 'instead'
  | 'adds'
  | 'part'
  | 'standing'
  | 'task'
  | 'forget'
  | 'only_you'
  | 'everyone'
  | 'both_spaces';
export interface Phrase {
  class: PhraseClass;
  /** The sentence in which it stands. */
  sentence: Sentence;
  /** Where in the words what it is said of may stand: its clause, or what that clause points to when it says nothing itself. */
  about: readonly Place[];
  /** What the sentence says beside it. */
  rest: string;
  /** The phrase itself, in small letters. */
  said: string;
}

export interface Place {
  start: number;
  end: number;
}

const plainQuotes = (s: string): string => s.replace(/[’‘]/g, "'");
const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
const AT_END = '(?=\\s*(?:$|[^\\s\\p{L}\\p{N}]|(?:and|for|in|at|on|from)\\s))';
const pattern = (phrase: string, start = false): RegExp => {
  // "It is mine too" adds something, and "it is too high" does not.
  if (phrase.endsWith('$')) return new RegExp(`${pattern(phrase.slice(0, -1)).source}${AT_END}`, 'iu');
  const words = plainQuotes(phrase)
    .split(' ')
    .map((w) => (w === '*' ? '[^\\s,;.!?]+(?: [^\\s,;.!?]+){0,5}' : escaped(w)))
    .join('\\s+');
  if (UNSPACED.test(phrase)) return new RegExp(words, 'iu');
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

const NOT =
  /(?<![\p{L}\p{N}])(?:not|never|no|nobody|without|cannot|stop|\p{L}+n['’]?t|nicht|nie|kein\p{L}*|nunca|jamás|ne)(?![\p{L}\p{N}])/iu;
/** What a phrase means when the words before it, in its own clause, say the contrary. */
const DENIED: Partial<Record<PhraseClass, PhraseClass | null>> = {
  ...{ forget: 'fact', everyone: 'only_you', only_you: null, both_spaces: null, part: null },
};
const LITTLE = new Set(
  `that this it them these those what i you we they he she me us said told tell about from your memory please just the a
  an and but or so if to of is are was be have has all can could may should must will would like want let do does ok okay
  yes no don doesn didn isn won know sure keep between for also too by way as with now das es bleibt bitte aber und nur ja mal`.split(
    /\s+/,
  ),
);
/** Whether words say something themselves, or only point to what stands beside them. */
export const saysLittle = (words: string): boolean =>
  (words.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !LITTLE.has(w) && w.length > 1)
    .length === 0;

/** The phrases in the owner's own words, clause by clause. */
export function phrasesIn(words: string, o: { answersBot: boolean }): Phrase[] {
  const sentences = sentencesOf(words);
  return sentences.flatMap((sentence, n) => {
    const text = plainQuotes(sentence.text);
    const clauses = clausesOf(text);
    /** Of a phrase at a place of the sentence: what it is said of. */
    const aboutOf = (at: number, hit: RegExp): readonly Place[] => {
      const whole = { start: sentence.start, end: sentence.end };
      const clause = clauses.find((c) => at >= c.start && at < c.end);
      if (clause === undefined) return [whole];
      if (!saysLittle(text.slice(clause.start, clause.end).replace(hit, ' ')))
        return [{ start: sentence.start + clause.start, end: sentence.start + clause.end }];
      if (!saysLittle(text.replace(hit, ' '))) return [whole];
      const beside = sentences[n - 1] ?? sentences[n + 1];
      return beside === undefined ? [whole] : [whole, { start: beside.start, end: beside.end }];
    };
    const found = (patterns: readonly RegExp[], name: PhraseClass): Phrase[] => {
      for (const p of patterns) {
        const at = text.search(p);
        if (at < 0) continue;
        const clause = clauses.find((c) => at >= c.start && at < c.end);
        const denied = name in DENIED && NOT.test(text.slice(clause?.start ?? 0, at));
        const meant = denied ? DENIED[name] : name;
        if (meant === null || meant === undefined) return [];
        const rest = (denied ? text.slice(0, at).replace(NOT, ' ') + text.slice(at) : text)
          .replace(p, ' ')
          .trim();
        const said = (p.exec(text)?.[0] ?? '').toLowerCase();
        return [{ class: meant, sentence, about: aboutOf(at, p), rest, said }];
      }
      return [];
    };
    const all = ANYWHERE.flatMap((c) => found(c.patterns, c.class));
    const answers =
      n === 0 && o.answersBot && !all.some((p) => p.class === 'correction')
        ? found(AFTER_BOT, 'correction')
        : [];
    // "Never forget" is one phrase, and "never" in it asks for nothing else.
    const kept = all.some((p) => p.class === 'fact');
    return [...all, ...answers].filter((p) => !kept || (p.class !== 'forget' && p.class !== 'standing'));
  });
}

/** Whether a phrase of this class is said of what stands at a place. Where that is unknown, `inDoubt`. */
export const isSaidOf = (
  phrases: readonly Phrase[],
  name: PhraseClass,
  at: Place | null,
  inDoubt: boolean,
): boolean =>
  phrases.some(
    (p) =>
      p.class === name && (at === null ? inDoubt : p.about.some((a) => at.start < a.end && a.start < at.end)),
  );
