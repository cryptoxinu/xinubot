import type { Reader } from '../engine/rows.ts';
import { smallWordsOf } from './language.ts';
import { bodyWithin } from './lint.ts';
import { NO_NAME } from './lint-rules.ts';
import { SMALL_WORDS, plain, wordsOf } from './normalise.ts';
import { specificsOf, statedIn } from './specifics.ts';
import type { Draft, DraftContext } from './types.ts';

/*
 * How the owner writes is no secret from whoever gets a message in their voice. What they wrote to others in the samples of
 * that voice is. So the voice of a draft counts as nothing private only where code finds nothing of a sample in the text
 * (rule 31, SEC-145). What it cannot tell counts as something, which costs the owner one look at the card.
 */

/** So many words in a row, one of them telling, are the words of a sample and no turn of phrase. */
const SAME_WORDS = 5;
/** Words that any message may have, beside the small ones. */
const ORDINARY: ReadonlySet<string> = new Set(
  "hi hello hey dear thanks thank please yes yeah sure ok okay sorry best kind warm regards cheers sincerely good great fine happy glad nice well let know see look looking forward hear hearing get give got go going come send call take make need want think hope sounds soon back again still now today tomorrow yet time day questions question like may might shall much many one first next last new right can't won't didn't doesn't".split(
    ' ',
  ),
);
/** A letter of a script in which capitals and spaces do not tell the names and the words. */
const OTHER_SCRIPT = /[^\P{L}\p{Script=Latin}]/u;
const LARGE = /\p{Lu}[\p{L}'’-]*/gu;
const IN_SENTENCE = /(?<=[\p{Ll}\p{N},]["')]?\s)\p{Lu}[\p{L}'’-]*/gu;

const bare = (word: string): string => word.replace(/'(?:s|ll|re|ve|d|m)$/, '');
const wordsIn = (text: string): string[] => wordsOf(plain(text)).map(bare);
const namesBy = (form: RegExp, texts: readonly string[]): string[] =>
  texts.flatMap((t) => t.match(form) ?? []).flatMap(wordsIn);

export interface Shown {
  /** What the writer was shown of how the owner writes to others. */
  samples: readonly string[];
  /** Texts that may say the same: what was asked for, and the thread. */
  said: readonly string[];
  /** Of the owner and those who get it. */
  names: readonly string[];
  /** Of everybody whom the space knows. */
  people: readonly string[];
  language: string;
}

/** Whether this has a name, a figure, an address or a run of words that a sample has and nothing else in the request. */
export function hasOfSamples(m: { text: string; subject?: string }, s: Shown): boolean {
  if (s.samples.length === 0) return false;
  const texts = [m.text, m.subject ?? ''];
  const small = smallWordsOf(s.language);
  if (small === null || texts.some((t) => OTHER_SCRIPT.test(t))) return true;

  const [known, before] = [statedIn(s.said), statedIn(s.samples)];
  const isFigure = texts
    .flatMap(specificsOf)
    // "One" is said of anything.
    .filter((f) => !/^one$/i.test(f.text) && !f.keys.some((k) => known.has(k)))
    .some((f) => [...statedIn([f.text])].some((k) => before.has(k)));
  if (isFigure) return true;

  const said = new Set([...s.said, ...s.names].flatMap(wordsIn));
  const isTelling = (w: string): boolean =>
    !said.has(w) && !small.has(w) && !SMALL_WORDS.has(w) && !ORDINARY.has(w) && !NO_NAME.has(w);
  const inSamples = new Set(s.samples.flatMap(wordsIn));
  const people = s.people.flatMap(wordsIn).filter((w) => inSamples.has(w));
  const names = new Set([...namesBy(IN_SENTENCE, s.samples), ...people].filter(isTelling));
  // The first word of a sentence may be a name or not. It counts where the message has it with a capital too.
  const maybe = new Set(namesBy(LARGE, s.samples).filter(isTelling));
  const large = texts.some((t) => /\p{Lu}/u.test(t)) ? namesBy(LARGE, texts) : texts.flatMap(wordsIn);
  if (texts.flatMap(wordsIn).some((w) => names.has(w)) || large.some((w) => maybe.has(w))) return true;

  const runs = new Set(s.samples.flatMap((t) => runsOf(wordsIn(t))));
  return [bodyWithin(m.text).body, m.subject ?? ''].some((t) => {
    const words = wordsIn(t);
    return runsOf(words).some(
      (run, i) => runs.has(run) && words.slice(i, i + SAME_WORDS).some(isTelling),
    );
  });
}
const runsOf = (words: readonly string[]): string[] =>
  words.slice(SAME_WORDS - 1).map((_, i) => words.slice(i, i + SAME_WORDS).join(' '));

/** What a draft keeps of this. `old`: the draft whose text it takes the place of. */
export const samplesIn = (
  w: { isFree: boolean; voice: { slug: string } },
  old: Pick<Draft, 'context' | 'voice'> | null,
): Pick<DraftContext, 'freeOf' | 'quoted'> => ({
  ...(w.isFree ? { freeOf: w.voice.slug } : {}),
  ...(w.isFree && (old === null || neverQuoted(old)) ? {} : { quoted: true }),
});
const neverQuoted = (d: Pick<Draft, 'context' | 'voice'>): boolean =>
  d.context.quoted !== true && d.context.freeOf === d.voice;

/**
 * Whether the bot may know something of the samples of this voice already, by a draft that it has read. What it asks for is
 * then no proof that a word is not theirs. `isLabelled`: the voice is among the sources of what the chat holds.
 */
export function mayKnowSamples(r: Reader, threadId: string, voice: string, isLabelled: boolean): boolean {
  if (!isLabelled) return false;
  const drafts = r
    .prepare('SELECT voice, context FROM drafts WHERE thread_id = ? AND voice = ?')
    .all([threadId, voice])
    .map((d) => ({ voice, context: JSON.parse(String(d['context'])) as DraftContext }));
  return drafts.length === 0 || !drafts.every(neverQuoted);
}
