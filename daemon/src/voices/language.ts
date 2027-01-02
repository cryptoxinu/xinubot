import { wordsOf } from './normalise.ts';

const LEAST_LETTERS = 20;
/** Small words that a language cannot do without, those of its neighbours left out where they tell nothing. */
const SMALL: Readonly<Record<string, string>> = {
  en: "the and to of is in it you that for on with are this have be at not we i'm it's can will your my do so if was but what when i me just don't",
  es: 'el la los las de que y en un una es por con para no se lo como más pero su mi te está estoy hola gracias mañana cuando si muy qué del al nos tengo puedes esta',
  fr: "le la les de des et un une est je vous nous pas que qui dans pour sur avec ce au du plus tu c'est j'ai ne mais on merci bonjour demain bien à il elle sont être votre",
  de: 'der die das und ist nicht ich du wir sie ein eine zu mit auf für von den dem im es auch aber noch wie morgen danke hast kann habe wenn um am bei uns dir mir bitte',
  it: 'il lo la gli di che e un una è per con non sono ho si ci come più ma mi ti del della al domani grazie ciao anche se questo quando puoi alle nel',
  pt: 'o os as de que e um uma é para com não se por mais mas eu você está estou no na do da amanhã obrigado obrigada quando pode ao muito também isso seu',
  nl: 'de het een en van ik je is niet dat te op met voor we zijn aan er maar ook als nog morgen bedankt kan heb hebben jij wij naar om bij dit wat goed',
  sv: 'och att det är en ett på jag du inte som för med vi har den till av om så kan men imorgon tack från när var ska',
  da: 'og at det er en et på jeg du ikke som for med vi har den til af om så kan men i morgen tak fra når hvor skal være',
  pl: 'i w nie na się jest to że do z jak ja ty my co ale czy tak za od po dla mam jutro dzięki dziękuję proszę będzie przez',
  tr: 've bir bu da de için ile ben sen biz ne var yok çok ama daha gibi yarın teşekkürler mi değil olarak kadar',
};
const WORDS = new Map(Object.entries(SMALL).map(([lang, s]) => [lang, new Set(s.split(' '))]));
/** Null for a language of which nobody has written them down. */
export const smallWordsOf = (language: string): ReadonlySet<string> | null => WORDS.get(language) ?? null;
/** Signs that only one of these languages writes. */
const OWN_SIGNS: readonly [string, RegExp][] = [
  ['es', /[ñ¿¡]/u],
  ['de', /[ß]/u],
  ['pt', /[ãõ]/u],
  ['pl', /[ąęłśźżćń]/u],
  ['tr', /[ğışİ]/u],
];
const SCRIPTS: readonly [string, RegExp][] = [
  ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ['ko', /\p{Script=Hangul}/gu],
  ['zh', /\p{Script=Han}/gu],
  ['uk', /[іїєґ]/giu],
  ['ru', /\p{Script=Cyrillic}/gu],
  ['el', /\p{Script=Greek}/gu],
  ['he', /\p{Script=Hebrew}/gu],
  ['ar', /\p{Script=Arabic}/gu],
  ['th', /\p{Script=Thai}/gu],
  ['hi', /\p{Script=Devanagari}/gu],
];

/** The language of a text, told here on this Mac. Null under twenty letters, and when it could be more than one. */
export function languageOf(text: string): string | null {
  // An address or a link has the letters of no language.
  const said = text.replace(/\S*(?:@|:\/\/|www\.)\S*/gu, ' ').toLowerCase();
  const letters = said.match(/\p{L}/gu)?.length ?? 0;
  for (const [lang, signs] of SCRIPTS) {
    const n = said.match(signs)?.length ?? 0;
    // One sign says a word where Latin letters need five.
    const least = ['ja', 'ko', 'zh'].includes(lang) ? LEAST_LETTERS / 5 : LEAST_LETTERS;
    if (lang === 'uk' ? n >= 2 && letters >= least : n >= least && n > letters / (lang === 'ja' ? 6 : 2))
      return lang;
  }
  if (letters < LEAST_LETTERS) return null;
  const words = wordsOf(said).map((w) => w.replaceAll('’', "'"));
  const scores = [...WORDS].map(([lang, small]): [string, number] => {
    const signs = OWN_SIGNS.find(([l]) => l === lang)?.[1].test(said) === true ? 2 : 0;
    return [lang, words.filter((w) => small.has(w)).length + signs];
  });
  const [[lang, best] = ['', 0], [, next] = ['', 0]] = scores.sort((a, b) => b[1] - a[1]);
  // Small words are a good part of what anybody writes. Fewer than that is a list of names, or another language.
  return best >= 2 && best >= words.length / 8 && best > next ? lang : null;
}

const NAMES: Readonly<Record<string, string>> = {
  ...{ english: 'en', spanish: 'es', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt' },
  ...{
    dutch: 'nl',
    swedish: 'sv',
    danish: 'da',
    polish: 'pl',
    turkish: 'tr',
    russian: 'ru',
    ukrainian: 'uk',
  },
  ...{ greek: 'el', hebrew: 'he', arabic: 'ar', japanese: 'ja', korean: 'ko', chinese: 'zh', thai: 'th' },
  hindi: 'hi',
};
/** With a large or a small first letter, as the names of people are told by theirs. */
const either = (words: string): string =>
  `(?:${words.replace(/(^|\|)([a-z])/g, (_, bar: string, c: string) => `${bar}[${c.toUpperCase()}${c}]`)})`;
const IN_IT = `(?:[Ii]n|[Ii]nto) (${either(Object.keys(NAMES).join('|')).slice(3, -1)})\\b`;
const WRITING = either('write|text|answer|reply|respond|say|tell|ask|put|draft|phrase|word|translate|thank');
const MESSAGE = '(?:message|mail|email|e-mail|text|note|letter|reply|answer|post|whole thing)';
const PERSON = `(?:him|her|them|\\p{Lu}[\\p{L}'’.-]*(?: \\p{Lu}[\\p{L}'’.-]*){0,3}|(?:my|our|the) \\p{L}+)`;
const THING = `(?:it|this|that|everything|all of it|(?:the|this|my|a) ${MESSAGE})`;
/** What may follow. Before anything else the language belongs to a thing that is spoken of: "the contract in German is". */
const DONE = `(?=\\s*(?:$|[.,;:!?)\\n–-])| (?:please|that|whether|if|for|about|and|but|because|so|when)\\b)`;
const WANTED = [
  `(?<!\\p{L})${WRITING}(?: back)?(?: ${THING})?(?: (?:to )?${PERSON})? ${IN_IT}${DONE}`,
  `(?<!\\p{L})(?:${either('it|this')}|[Tt]he ${MESSAGE}) (?:should|must|has to|is to) be (?:written )?${IN_IT}${DONE}`,
  // A clause of its own.
  `(?:^|[.,;:!?(\\n–-])\\s*(?:[Aa]nd |[Pp]lease ){0,2}${IN_IT}(?: please)?\\s*(?=$|[.,;:!?)\\n–-])`,
].map((form) => new RegExp(form, 'u'));
/** The language that a brief asks to write in. One that it only speaks of is none. */
export const wantedLanguage = (brief: string): string | null =>
  WANTED.flatMap((form) => NAMES[form.exec(brief)?.[1]?.toLowerCase() ?? ''] ?? [])[0] ?? null;
export const nameOfLanguage = (lang: string): string => {
  const name = Object.keys(NAMES).find((n) => NAMES[n] === lang);
  return name === undefined ? lang : `${name[0]?.toUpperCase() ?? ''}${name.slice(1)}`;
};
