import { UNIT } from './cues.ts';
import type { Found } from './kinds.ts';
import { bare, isSpoken, tokens, wordSet } from './text.ts';

/*
 * The words that restore a wallet: twelve to twenty-four plain words, one after another, with numbers or not, in lines
 * or not. Once there is such a list, all of it goes: half of one is as good as the whole to somebody who can guess.
 */

interface Place {
  start: number;
  end: number;
}

const NAMES_ONE =
  /(?<!\p{L})(?:recovery|seed|backup|mnemonic|wallet|secret|twelve|fifteen|eighteen|twenty-?four|12|15|18|24|zwölf|vierundzwanzig|doce|veinticuatro|douze|vingt-quatre|dodici|doze|twaalf)[ -](?:words?|phrase|wörter|palabras|mots|parole|palavras|woorden)(?!\p{L})|(?<!\p{L})(?:seed|wiederherstellungs)(?:words|phrase|wörter)(?!\p{L})/giu;
/**
 * "The words for my wallet", "metamask:", "the seed is", "backup:": what such a list opens, or its short name. It says
 * less, so the list has to be a whole one.
 */
const OPENS_WITH_ONE =
  /(?<!\p{L})(?:wallets?|trezor|metamask|electrum|ledger (?:nano|wallet|backup)|mnemonic|keystore|semilla|seed(?![ -](?:lists?|catalog(?:ue)?s?|packets?|orders?|mix|potato(?:es)?|oil|money|round|funding|trays?|swap))|(?:ledger|recovery|backup|phrase|words|frase|palabras|mots|parole|wörter|wiederherstellung|recuperación|récupération|recupero|12|15|18|21|24|twelve|twenty-?four|zwölf|vierundzwanzig|doce|veinticuatro|douze|vingt-quatre|dodici|ventiquattro)(?=\s*[:=]| (?:is|are|ist|sind|es|son|est|sont|è|sono)(?!\p{L})))(?!\p{L})/giu;
const WHOLE: ReadonlySet<number> = new Set([12, 15, 18, 21, 24]);
/** Fewer than these are no list, and nobody has more. */
const [FEWEST, MOST] = [10, 24];
/** As many as the shortest whole list has, whatever is said with them, and a part of one behind its name. */
const [SHORTEST, PART] = [12, 4];
/** In characters, with the numbers and the words between its rows. */
const LONGEST = 600;
/** Words of a sentence. No list of such words has them, and a sentence of ten words nearly always does. */
const OF_A_SENTENCE = wordSet(
  'are was were been dont lose for your his her their its from but not does did has had could would should into they them which',
  'der die das den dem ein eine ist sind und auf für mit nicht wir ihr sie',
  'los las del por para con una está son que les des est sont pour avec dans une sur',
  'gli della sono per con nella het een zijn voor met os uma são',
);
/**
 * A comparison or a pronoun can separate clauses in a long instruction. Keep the wider reading
 * when the owner or the reader has identified a list.
 */
const IN_PROSE = new Set([...OF_A_SENTENCE, 'anything', 'than']);
/** What people say between two rows. */
const JOINS =
  /^(?:the|and|then|next|now|first|second|third|fourth|last|finally|row|line|group|part|rest|und|dann|y|luego|et|puis|e|poi|en|dan)$/u;
const COURTESY = /^(?:thanks|thank|please|okay|danke|bitte|gracias|merci|grazie|keep|save|store|remember)$/u;

/** What stands between two words of a list when nobody wrote a word there. */
const GAP = /^[\s,.;:/|()•*–-]*$/u;
const ARTICLE = /^(?:the|la|el|le|die|der|de)$/u;

/** The runs of such words in a text, each with how many there are. A number of a line belongs to the word behind it. */
function runs(text: string, from: number, sentenceWords = OF_A_SENTENCE): (Place & { count: number })[] {
  const out: (Place & { count: number })[] = [];
  let run: (Place & { count: number }) | undefined;
  let last = { word: '', end: from };
  let number: Place | undefined;
  for (const m of text.slice(from).matchAll(/[\p{L}'’]+|\d+/gu)) {
    const [said, start] = [m[0], from + m.index];
    const word = said.toLowerCase();
    if (!GAP.test(text.slice(last.end, start))) run = undefined;
    const isJoin = JOINS.test(word) || /^\d{1,2}$/.test(said);
    const isListed =
      /^\p{L}\p{Ll}{2,7}$/u.test(said) && !isJoin && !sentenceWords.has(word) && !COURTESY.test(word);
    // "The next row" stands between two rows, "the drawer" in a sentence.
    if (!isJoin && ARTICLE.test(last.word)) run = undefined;
    if (isListed && (run?.count ?? 0) < MOST) {
      if (run === undefined) out.push((run = { start: number?.start ?? start, end: 0, count: 0 }));
      run.end = start + said.length;
      run.count++;
    } else if (!isJoin) run = undefined;
    number = /^\d{1,2}$/.test(said) ? { start, end: start + said.length } : undefined;
    last = { word, end: start + said.length };
  }
  return out.map((r) => behindDash(text, r));
}
/** "Wallet - harvest pencil …": what stands before the dash is its name when a whole list stands behind it. */
function behindDash(text: string, r: Place & { count: number }): Place & { count: number } {
  const dash = /\s[-–—]\s+(?=\p{L})/u.exec(text.slice(r.start, r.end));
  if (dash === null) return r;
  const start = r.start + dash.index + dash[0].length;
  // "Wallet recovery phrase - …": three words and twelve are fifteen, and that is a whole list as well.
  if (WHOLE.has(r.count) && text.slice(r.start, start).search(NAMES_ONE) < 0) return r;
  const count = text.slice(start, r.end).match(/[\p{L}'’]+/gu)?.length ?? 0;
  return WHOLE.has(count) ? { ...r, start, count } : r;
}

/** So far behind its name a list begins. */
const NEAR = 60;
const listsBehind = (text: string, names: RegExp, isEnough: (count: number) => boolean): Place[] =>
  [...text.matchAll(names)].flatMap((m) => {
    const from = m.index + m[0].length;
    return runs(text.slice(0, from + NEAR + LONGEST), from).filter(
      (r) => r.start - from <= NEAR && isEnough(r.count),
    );
  });
/** The lists that the text itself calls one: "my recovery words are …", "wallet words: 1. … 2. …". */
export function wordLists(text: string): Found[] {
  const named = listsBehind(text, NAMES_ONE, (n) => n >= FEWEST);
  const own = named.length > 0 ? named : listsBehind(text, OPENS_WITH_ONE, (n) => WHOLE.has(n));
  return own.map(({ start, end }) => ({ start, end, kind: 'recovery', field: 'codes', by: 'form' }));
}

/** Keep offsets intact. Links, numbered instructions and measures are not rows of words.
 * Named lists are still read whole, including their numbers. */
function plainWords(text: string): string {
  return text
    .replace(/https?:\/\/\S+|(?<=\p{L}[ \t]\p{L}+[ \t])\d{1,2}(?=,)/giu, (part) => '#'.repeat(part.length))
    .replace(
      /(?<=\p{L}[ \t]\p{L}+[ \t]|\b(?:than|over|under|above|below|most|least)\s+)\d{1,2}(?=\s+(\p{L}+))/giu,
      (n, unit: string) => (UNIT.test(unit.toLowerCase()) ? '#'.repeat(n.length) : n),
    );
}

/**
 * What a reader has to see, as code does not say that it is one: twelve plain words in a row or more, and a few of them
 * behind the name of a list, which people give in parts as well.
 */
export const mayBeOfAList = (text: string): Place[] => [
  ...runs(plainWords(text), 0, IN_PROSE).filter((r) => r.count >= SHORTEST),
  ...[NAMES_ONE, OPENS_WITH_ONE].flatMap((names) => listsBehind(text, names, (n) => n >= PART)),
];

/** "Four one one one, one one one one …": a number that is said, and no list of words. */
const isFigures = (said: string): boolean => {
  const words = tokens(said);
  return 2 * words.filter((t) => isSpoken(bare(t.text))).length > words.length;
};
/** Three of the words name the list they stand in: with them all of it goes, whoever found the three. */
export function withWholeLists(text: string, found: readonly Found[]): Found[] {
  const inOne = runs(text, 0)
    .filter((r) => r.count >= FEWEST && !isFigures(text.slice(r.start, r.end)))
    .filter((r) => {
      const pieces = found.filter((f) => r.start < f.end && f.start < r.end);
      return pieces.flatMap((f) => text.slice(f.start, f.end).match(/\p{L}{3,}/gu) ?? []).length >= 3;
    });
  const isIn = (f: Place): boolean => inOne.some((r) => r.start < f.end && f.start < r.end);
  return [
    ...found.filter((f) => !isIn(f)),
    ...inOne.map(({ start, end }): Found => ({ start, end, kind: 'recovery', field: 'codes', by: 'reader' })),
  ].sort((a, b) => a.start - b.start);
}
