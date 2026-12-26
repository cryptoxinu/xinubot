import { plain } from './normalise.ts';
import type { Features } from './types.ts';

const listed = (words: string): Set<string> => new Set(words.split(/\s+/).filter((w) => w !== ''));

/** What a wish about the writing is made of beside its subject. No name, nobody but the owner and the bot, no fact. */
const SMALL = listed(`
  a an the it it's its this that that's these those is isn't are aren't was be been being am i i'm i'd i'll me my you your
  you're we us our do don't does doesn't did didn't not no never always only just also too very much more most less least
  so as like than or with without of in on to for at by from up down out off way bit little lot quite rather again still
  other another same one two three first last next all any every some each both few many enough please should shouldn't
  would wouldn't could can can't must may will won't let's let make makes made making write writes writing written say
  says saying said use uses using used keep keeps cut drop leave remove add put get give go try need want prefer read
  reads feel feels look looks seem seems start starts begin begins open opens close closes end ends finish change
  replace avoid stop skip lose right wrong good better best bad worse fine nice great okay ok thanks yes how what where
  here there now then really actually maybe kind sort such something anything nothing if when time times own normally
  usually ever everyone everybody
  bitte es das ist den die der ein eine einen nicht kein keine zu so etwas mehr weniger viel sehr mach schreib schreibe
  klingt ohne mit als wie ich mir mich du nur noch mal immer nie
  más menos muy es no tan el la un una sin con que lo hazlo escríbelo quiero por favor demasiado siempre nunca`);
/** What it can be about. One of these has to be there. */
const STYLE = listed(`
  warm warmer warmly warmth cold colder cool friendly friendlier formal formally informal informally casual casually
  relaxed loose looser stiff polite politer rude blunt direct short shorter long longer brief briefer simple simpler
  plain plainer clear clearer tight tighter crisp concise punchy light lighter serious soft softer harsh hard harder
  firm firmer gentle gentler strong stronger enthusiastic excited apologetic humble confident pushy salesy cheesy corny
  corporate robotic robot machine human natural naturally personal personally professional impersonal distant chatty
  wordy verbose fancy flowery stuffy generic vague dry flat sound sounds sounded sounding tone voice style wording word
  words phrase phrases sentence sentences paragraph paragraphs line lines text greeting greetings opening closing
  signoff sign-off signature hello hi hey dear regards cheers sincerely exclamation mark marks question questions emoji
  emojis dash dashes comma commas semicolon semicolons bullet bullets list lists capital capitals lowercase uppercase
  contractions letter letters small case slang jargon buzzwords filler fluff cliché clichés adjectives adverbs small-talk intro everyday english
  german spanish
  kurz kürzer lang länger locker lockerer förmlich förmlicher formell formeller warm wärmer freundlicher persönlicher
  einfach einfacher direkter sachlicher höflicher ton stil satz sätze wort wörter anrede gruß steif
  corto corta largo larga breve cálido cálida cercano cercana cordial directo directa sencillo sencilla natural tono
  estilo saludo despedida frase frases palabra palabras`);
/** Somebody else than the two who talk. */
const OTHERS = listed(
  'he she they him her them his hers their theirs who whose er sie ihm ihn ihr ihre ihnen él ella ellos su sus',
);

const QUOTED = /["“„«]([^"“”„«»]*)["”“»]/gu;
const BETWEEN =
  /[.!?;:,()\n]+|(?<![\p{L}'’-])(?:and|but|because|since|und|aber|weil|denn|y|pero|porque)(?![\p{L}'’-])/giu;
const WORD = /[\p{L}\p{N}#]+(?:['’-][\p{L}\p{N}]+)*/gu;
const MOST_QUOTED = 4;

/** Words that are quoted as words: a few plain ones, with nobody and no figure in them. */
function isPhrase(quoted: string): boolean {
  const words = quoted.match(WORD) ?? [];
  return (
    words.length > 0 &&
    words.length <= MOST_QUOTED &&
    !/[\p{N}#]/u.test(quoted) &&
    !words.slice(1).some((w) => /^\p{Lu}/u.test(w)) &&
    !words.some((w) => OTHERS.has(plain(w)))
  );
}
const isAbout = (part: string): boolean => {
  const words = (part.match(WORD) ?? []).map(plain);
  return (
    words.every((w) => SMALL.has(w) || STYLE.has(w) || /^[1-9]$/.test(w)) &&
    (words.some((w) => STYLE.has(w)) || part.includes('_'))
  );
};

interface Part {
  from: number;
  to: number;
  /** It is about how a text is written. */
  keeps: boolean;
  /** Which sentence it stands in. */
  sentence: number;
}
const ENDS = /[.!?]|^\n+$/;
function partsOf(said: string): Part[] {
  // Of the same length, so that each place is that of the words themselves.
  const mask = said.replaceAll(QUOTED, (all, quoted: string) =>
    (isPhrase(quoted) ? '_' : '#').repeat(all.length),
  );
  const parts: Part[] = [];
  let [from, sentence] = [0, 0];
  for (const m of [...mask.matchAll(BETWEEN), { index: mask.length, 0: '' }]) {
    const part = mask.slice(from, m.index);
    if (part.trim() !== '') parts.push({ from, to: m.index, keeps: isAbout(part), sentence });
    from = m.index + m[0].length;
    if (ENDS.test(m[0])) sentence += 1;
  }
  return parts;
}

/**
 * Of what the owner said about a draft, the part that is about how it is written: "Warmer, and no "kindly"". All else
 * goes, and with it every remark about somebody, since what is not known here as a word about writing is taken for one.
 */
export function aboutStyle(said: string): string | null {
  const parts = partsOf(said);
  // Parts that stood together stay as they were said.
  const kept: string[] = [];
  let start: number | null = null;
  for (const [i, p] of parts.entries()) {
    if (!p.keeps) continue;
    start ??= p.from;
    if (parts[i + 1]?.keeps === true) continue;
    kept.push(said.slice(start, p.to).trim());
    start = null;
  }
  return kept.length === 0 ? null : kept.join(', ');
}

/** "Always", "from now on": it is about every message, and not about this one. */
const LASTING =
  /(?<!(?:n't|\bnot|\bnicht|\bno) )(?<![\p{L}'’-])(?:always|never|from now on|(?:in )?every (?:time|message|text)|(?:to|for) (?:everyone|everybody)|immer|nie|siempre|nunca)(?![\p{L}'’-])/iu;
/**
 * Of what the owner said, the sentences that are a rule for all that is written. Each is so with all of its words: what is
 * dropped from "With Ann, never use emoji" says that it is a rule for one.
 */
export function lastingIn(said: string): string | null {
  const all = [...Map.groupBy(partsOf(said), (p) => p.sentence).values()].flatMap((parts) => {
    const [first, last] = [parts[0], parts.at(-1)];
    if (first === undefined || last === undefined || parts.some((p) => !p.keeps)) return [];
    const words = said.slice(first.from, last.to).trim();
    return LASTING.test(words.replaceAll('’', "'")) ? [words] : [];
  });
  return all.length === 0 ? null : all.join('. ');
}

const NOT =
  /(?<![\p{L}'’-])(?:no|never|not|without|avoid|skip|drop|stop|lose|cut|remove|\p{L}+n't|kein|keine|nie|ohne|sin|nunca)(?![\p{L}'’-])/iu;
const SMALL_LETTERS = /\b(?:small letters?|lower ?case)\b/i;
const CAPITALS = /\b(?:capitals?|capital letters?|upper ?case)\b/i;
/** The habits that these words name, for what code itself holds a text to. The rest of them is for the model to read. */
export function askedFor(about: string): Partial<Features> {
  return about
    .replaceAll('’', "'")
    .split(/[.!?;:,\n]+|\s(?:but|aber|pero)\s/iu)
    .reduce<Partial<Features>>((all, part) => {
      const isNot = NOT.test(part);
      const has = (what: RegExp): boolean => what.test(part);
      return {
        ...all,
        ...(has(SMALL_LETTERS)
          ? { capitals: isNot ? ('standard' as const) : ('lower' as const) }
          : has(CAPITALS)
            ? { capitals: isNot ? ('lower' as const) : ('standard' as const) }
            : {}),
        ...(has(/\bcontractions?\b/i)
          ? { contractions: isNot ? ('never' as const) : ('always' as const) }
          : {}),
        ...(isNot && has(/\bexclamation/i) ? { exclamations: 0 } : {}),
        ...(isNot && has(/\bemojis?\b/i) ? { emoji: 'none' as const } : {}),
        ...(isNot && has(/\bsemicolons?\b/i) ? { semicolons: false } : {}),
        ...(isNot && has(/\bdash(?:es)?\b/i) ? { dashes: false } : {}),
        ...(isNot && has(/\b(?:bullets?|lists?)\b/i) ? { lists: false } : {}),
      };
    }, {});
}
