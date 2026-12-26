import { predicateOf, shownKey } from '../../memory/predicates.ts';
import { type Stems, isStop } from '../../memory/retrieve/stems.ts';
import { UNSPACED, holds, plain } from '../../memory/tombstones.ts';
import {
  COMMON,
  COMMON_MORE,
  COMMON_THINGS,
  COUNTED,
  FILLER,
  FILLER_MORE,
  KEPT_AS,
  WITHOUT,
} from './common-words.ts';
import { sentencesOf } from './sent-on.ts';

/** What is kept of something sensitive, as far as a text can say it. */
export interface Kept {
  predicate: string;
  value: string;
}
/** `sure`: it says that very thing. `maybe`: the words are the same and can as well mean something else. */
export type Says = 'sure' | 'maybe' | null;
/** How a text says a thing (R-543): in any thread, and in one in which that thing was shown. */
export interface Grade {
  anywhere: Says;
  shown: Says;
}

/** `gap`: nothing by itself, and what stands on both sides of it is no phrase. `topic`: only names what it is about. */
type WordKind = 'gap' | 'topic' | 'common' | 'name' | 'rare';
interface Word {
  stem: string;
  kind: WordKind;
  /** Where or during what it was: no more than that by itself, when something else stands in the value. */
  isAside: boolean;
  isCapital: boolean;
  /** It means something besides, as Harbor and Stone do. */
  isCommon: boolean;
}

const SHORTEST = 3;
const LONG_PART = 3;

interface Lists {
  common: ReadonlySet<string>;
  filler: ReadonlySet<string>;
  /** Things, and words of the other languages. A name can look like one of them, as Harbor and Berg do. */
  commonMore: ReadonlySet<string>;
  fillerMore: ReadonlySet<string>;
  without: ReadonlySet<string>;
  keptAs: ReadonlyMap<string, ReadonlySet<string>>;
}
const LISTS = new WeakMap<Stems, Lists>();
function listsOf(stems: Stems): Lists {
  const had = LISTS.get(stems);
  if (had !== undefined) return had;
  const kinds = Object.entries(KEPT_AS);
  const [common, filler, commonMore, fillerMore, without, ...rest] = stems
    .of(
      [
        COMMON,
        FILLER,
        [...COMMON_THINGS, ...COMMON_MORE],
        FILLER_MORE,
        WITHOUT,
        ...kinds.map(([, x]) => x),
      ].map((x) => x.join(' ')),
    )
    .map((x) => new Set(x)) as [Set<string>, Set<string>, Set<string>, Set<string>, ...Set<string>[]];
  const keptAs = new Map(kinds.map(([kind], n) => [kind, rest[n] ?? new Set<string>()]));
  for (const s of [...commonMore]) commonMore.add(trimmed(s));
  const lists = { common, filler, commonMore, fillerMore, without: without ?? new Set<string>(), keptAs };
  LISTS.set(stems, lists);
  return lists;
}
/** Without the endings that the English tokenizer leaves: "langen", "flores". */
const trimmed = (stem: string): string => {
  const short = stem.replace(/(?:e[nmrs]?|n|[ao]s?|i)$/, '');
  return short.length >= 4 ? short : stem;
};
const KEPT_AS_OF: Readonly<Record<string, string>> = {
  ...{ salary: 'money', debt: 'money', savings: 'money', bank: 'bank', doctor: 'doctor', place: 'address' },
};

/**
 * The text without the words that the owner has said themselves: each is filled up, so that what is left stands where it
 * stood. What it is about is still to be read from the whole.
 */
export function withoutOwn(stems: Stems, text: string, own: readonly string[]): string {
  const [ofText = [], ...ofOwn] = stems.of([text, ...own]).map((x) => x.map(kin));
  const said = new Set(ofOwn.flat());
  const words = [...text.matchAll(WORDS)];
  if (words.length !== ofText.length) return text;
  let i = 0;
  return text.replace(WORDS, (word) => {
    const stem = ofText[i++] ?? '';
    return said.has(stem) && !isStop(stem) && !BINDS.has(stem) ? 'z'.repeat(word.length) : word;
  });
}
const WORDS = /[\p{L}\p{N}\p{M}]+/gu;

/** The same thing as a noun and as what one is: "asthma" and "asthmatic". The tokenizer keeps them apart. */
const KIN: ReadonlyMap<string, string> = new Map(
  [
    ['asthma', 'asthmat'],
    ['diabet', 'diabetic', 'diabetes'],
    ['epilepsi', 'epilept'],
    ['psychiatrist', 'psychiatr', 'psychiatri'],
    ['psychologist', 'psycholog', 'psychologi'],
    ['schizophrenia', 'schizophren'],
    ['anxieti', 'anxiou'],
    ['autism', 'autist'],
    ['arthriti', 'arthrit'],
    ['dyslexia', 'dyslex'],
    ['anaemia', 'anaem', 'anemia', 'anem'],
    ['psoriasi', 'psoriat'],
    ['neurosi', 'neurot'],
    ['psychosi', 'psychot'],
    ['bulimia', 'bulim'],
    ['anorexia', 'anorex'],
    ['insomnia', 'insomniac'],
    ['haemophilia', 'haemophiliac', 'hemophilia', 'hemophiliac'],
    ['coeliac', 'celiac'],
    ['pregnanc', 'pregnant'],
    ['alcohol', 'alcoholic', 'alcoholism'],
  ].flatMap(([first = '', ...more]) => more.map((x) => [x, first] as const)),
);
const kin = (stem: string): string => KIN.get(stem) ?? stem;
/** Whom one sees only for one kind of thing. */
const TELLS_WHY = /psychiatr|psycholog|psychother|oncolog/i;
const OWNERS = "(?:my|our|his|her|their|the|owner['’]s)";

/**
 * For each kept thing how the text says it. A thing said in quite other words is not found. `about`: the whole of it, when
 * some words of the text were taken out.
 */
export function gradesOf(stems: Stems, text: string, kept: readonly Kept[], about = text): Grade[] {
  if (kept.length === 0) return [];
  const lists = listsOf(stems);
  const keys = [...new Set(kept.map((k) => headOf(k)))];
  const kinsOf = (texts: string[]): string[][] => stems.of(texts).map((x) => x.map(kin));
  const [inText = [], ...rest] = kinsOf([
    text,
    ...kept.map((k) => k.value),
    ...keys.map((key) => [key.replaceAll('_', ' '), ...(predicateOf(key)?.words ?? [])].join(' ')),
  ]);
  const topicOf = new Map(keys.map((key, n) => [key, new Set(rest[kept.length + n])]));
  const isAbout = (part: string): ((key: string) => boolean) => {
    const named = new Set(stems.predicates(part, keys));
    const have = stems.of([part])[0] ?? [];
    return (key) =>
      named.has(key) || have.some((s) => lists.keptAs.get(KEPT_AS_OF[key] ?? '')?.has(s) === true);
  };
  const said: Said = {
    ...{
      text: plain(text),
      streets: asStreets(text),
      stems: new Set(inText),
      numbers: numbersSaid(text, about),
    },
    ...{ pairs: pairsOf(inText), squeezed: squeezed(text) },
    ...{ named: new Set(stems.predicates(about, keys)), isAbout: isAbout(about), isAboutIn: isAbout },
    ...{ isWithout: inText.some((s) => lists.without.has(s)), ...writtenIn(text, inText) },
  };
  return kept.map((k, n) => {
    const words = wordsIn(k, rest[n] ?? [], { ...lists, topic: topicOf.get(headOf(k)) ?? new Set() });
    return gradeOf(k, words, said);
  });
}
/** They bind two words into one thing: "mal di testa", "loss of hearing". */
const BINDS = new Set(
  'of the de del della di do da dos das du des au aux al la el no na nos nas y e'.split(' '),
);
function pairsOf(all: readonly string[]): Set<string> {
  const stems = all.filter((s) => !BINDS.has(s));
  return new Set(stems.slice(1).map((s, i) => `${stems[i] ?? ''} ${s}`));
}
const headOf = (k: Kept): string => shownKey(k.predicate).split('/')[0] ?? '';

interface Said {
  text: string;
  /** With every kind of street written in one way. */
  streets: string;
  stems: ReadonlySet<string>;
  /** Every two words that stand side by side. */
  pairs: ReadonlySet<string>;
  numbers: readonly SaidNumber[];
  /** Without any space or mark, for the numbers of papers. */
  squeezed: string;
  /** The predicates that the text names by their own words. */
  named: ReadonlySet<string>;
  /** Whether it speaks of a predicate at all, and whether a part of it does. */
  isAbout: (key: string) => boolean;
  isAboutIn: (part: string) => (key: string) => boolean;
  /** It speaks of what must not be in something. */
  isWithout: boolean;
  /** Words that stand in it only as parts of a longer name, as in "the Great Depression", */
  inNames: ReadonlySet<string>;
  /** and those that it writes small although it uses capitals. */
  small: ReadonlySet<string>;
}

const ALWAYS: Grade = { anywhere: 'sure', shown: 'sure' };

function gradeOf(k: Kept, words: readonly Word[], said: Said): Grade {
  const kind = predicateOf(k.predicate)?.sensitive ?? null;
  const key = headOf(k);
  // What has no known kind is sensitive because somebody said so, and then it counts like the closest ones.
  const isClose = kind === null || kind === 'health' || kind === 'identity';
  // Banks and streets are called after harbours and gardens.
  const isIn = ({ stem, isCapital, isCommon }: Word): boolean =>
    said.stems.has(stem) && !(CALLED.has(key) && isCapital && isCommon && said.small.has(stem));
  const telling = words.filter((w) => w.kind !== 'gap' && w.kind !== 'topic');
  const found = telling.filter((w) => isLong(w.stem) && isIn(w));
  const alone = found.filter((w) => w.kind !== 'common');
  const bound = words.filter((w) => !BINDS.has(w.stem));
  const pairs = bound.flatMap((w, i) => {
    const next = bound[i + 1];
    if (next === undefined || !saysMore(w, next) || !isIn(w) || !isIn(next)) return [];
    return said.pairs.has(`${w.stem} ${next.stem}`) && !(w.isAside && next.isAside) ? [[w, next]] : [];
  });
  const isWhole = holds(said.text, plain(k.value)) && (said.named.has(key) || UNSPACED.test(k.value));

  const number = numberSaid(k, said);
  if (number.anywhere === 'sure') return ALWAYS;
  if (codesIn(k.value).some((c) => said.squeezed.includes(c))) return ALWAYS;
  if (partsOf(k.value).some((part) => holds(said.text, plain(part)))) return ALWAYS;
  if (key === 'place' && housesIn(k.value).some((house) => holds(said.streets, house))) return ALWAYS;
  const why = TELLS_WHY.test(k.predicate) ? (k.predicate.split('/')[1] ?? '') : '';
  if (
    why !== '' &&
    new RegExp(`(?<!\\p{L})${OWNERS}\\s+${RegExp.escape(why)}(?!\\p{L})`, 'iu').test(said.text)
  )
    return ALWAYS;
  const rare = isClose ? alone.filter((w) => w.kind === 'rare') : [];
  // What has no known kind is kept in whole sentences, so one rare word of it is only a part of them.
  const signsIn = new Set(found.map((w) => w.stem)).size;
  if ((kind !== null || signsIn > 1) && rare.some((w) => !w.isAside && !said.inNames.has(w.stem)))
    return ALWAYS;
  if (isClose && (isWhole || pairs.some((pair) => pair.every((w) => w.kind !== 'name' && !w.isAside))))
    return ALWAYS;

  const shown = ((): Says => {
    if (number.shown === 'sure') return 'sure';
    const signs = new Set(found.map((w) => w.stem)).size + (number.shown === null ? 0 : 1);
    const isStrong = alone.length > 0 || number.shown !== null;
    // A second sign of the same fact makes it sure: another word of it, or what it is kept as.
    if (isStrong && signs > 1) return 'sure';
    if (pairs.some((pair) => pair.some((w) => w.kind === 'name' || w.kind === 'rare'))) return 'sure';
    const isAbout = said.isAbout(key);
    if (alone.length > 0 && isAbout && (key === 'doctor' || key === 'bank')) return 'sure';
    if (found.length > 0 && key === 'allergic_to' && said.isWithout) return 'sure';
    // A common word of money needs the very name of the thing beside it: "the loan for the car".
    const isBeside = kind === 'money' ? said.named.has(key) && key !== 'bank' : isAbout;
    if (
      pairs.length > 0 ||
      isWhole ||
      (isBeside && telling.some((w) => isIn(w) && !w.isAside)) ||
      number.shown !== null
    )
      return 'maybe';
    // Where one lives is one town of many, and beside a number of a phone stands whose it is.
    if (key === 'place' || key === 'phone') return null;
    if (alone.some((w) => !w.isAside || telling.every((x) => x.isAside || x.kind === 'common')))
      return 'maybe';
    // One common word is the fact only where nothing else stands in it.
    return isClose && telling.length === 1 && found.length === 1 ? 'maybe' : null;
  })();
  return rare.length > 0 || number.anywhere !== null
    ? { anywhere: 'maybe', shown: shown ?? 'maybe' }
    : { anywhere: null, shown };
}
const isLong = (stem: string): boolean => stem.length >= SHORTEST || UNSPACED.test(stem);
/** Two words side by side say more than each of them: "back pain". */
const saysMore = (a: Word, b: Word): boolean =>
  a.kind !== 'gap' && b.kind !== 'gap' && (a.kind !== 'topic' || b.kind !== 'topic');

const BEFORE_A_NAME = new Set(['in', 'at', 'by', 'near', 'dr', 'mr', 'mrs', 'ms']);
/** What follows one of them is where or during what something is. */
const ASIDE: ReadonlySet<string> = new Set([
  ...[
    'while',
    'during',
    'when',
    'near',
    'at',
    'on',
    'während',
    'beim',
    'am',
    'durante',
    'mientras',
    'cuando',
  ],
  ...[
    'cerca',
    'pendant',
    'quand',
    'près',
    'mentre',
    'quando',
    'vicino',
    'enquanto',
    'perto',
    'tijdens',
    'bij',
    'op',
  ],
]);
const TOWN_AFTER: ReadonlySet<string> = new Set(['in', 'near', 'en', 'à', 'a', 'em', 'bei']);
const AFTER_A_NAME = new Set(['has', 'is', 'was', 'had', 'takes', 'needs']);
/** Whoever treats one tells what for. */
const TREATS = /olog|iatr|therap/i;

function wordsIn(
  k: Kept,
  stemsOfValue: readonly string[],
  lists: Lists & { topic: ReadonlySet<string> },
): Word[] {
  const written = k.value.normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  // The tokenizer of the index has other borders in a few scripts. Those have no capitals either.
  const isAligned = written.length === stemsOfValue.length;
  // A doctor at a clinic is at just that one.
  const isAsideWord = (w: string): boolean => ASIDE.has(w) && !(w === 'at' && headOf(k) === 'doctor');
  const aside = isAligned ? written.findIndex((w, i) => i > 0 && isAsideWord(w.toLowerCase())) : -1;
  const isBehindRare = (i: number): boolean => {
    const before = stemsOfValue[i - 1];
    return (
      before !== undefined &&
      !isStop(before) &&
      ![lists.filler, lists.topic, lists.common, lists.commonMore, lists.fillerMore].some((x) =>
        x.has(before),
      )
    );
  };
  return stemsOfValue.map((stem, i): Word => {
    const word = isAligned ? (written[i] ?? stem) : stem;
    const isNamed = isAligned && isName(k, written, i);
    const isTown = isNamed && TOWN_AFTER.has(written[i - 1]?.toLowerCase() ?? '');
    const isAside = (aside >= 0 && i > aside) || isTown;
    const isCommon = [lists.common, lists.commonMore, lists.filler].some(
      (x) => x.has(stem) || x.has(trimmed(stem)),
    );
    const kindOf = (): WordKind => {
      const isSmall = isStop(word.toLowerCase()) || isStop(stem);
      if (/^\p{N}+$/u.test(word) || isSmall || lists.filler.has(stem)) return 'gap';
      if (lists.topic.has(stem)) return 'topic';
      if (isNamed && CALLED.has(headOf(k))) return 'name';
      if (lists.common.has(stem)) return 'common';
      if (isNamed) return 'name';
      if (lists.fillerMore.has(stem)) return 'gap';
      // What one cannot have is often a thing of every day. Behind a rare word it only says what of it: "latex gloves".
      if (headOf(k) === 'allergic_to' && !isBehindRare(i)) return 'rare';
      return lists.commonMore.has(stem) || lists.commonMore.has(trimmed(stem)) ? 'common' : 'rare';
    };
    return { stem, kind: kindOf(), isAside, isCapital: isAligned && isCapital(word), isCommon };
  });
}

/** Of these the value is somebody's name or that of a place, whatever the word means otherwise: Dr. Stone. */
const CALLED: ReadonlySet<string> = new Set(['doctor', 'bank', 'place']);

const isCapital = (word: string | undefined): boolean => word !== undefined && /^\p{Lu}.*\p{Ll}/u.test(word);
/** By its capital, as people write: in most things every such word, and of health only where a name stands. */
function isName(k: Kept, written: readonly string[], i: number): boolean {
  const word = written[i];
  if (!isCapital(word) || TREATS.test(word ?? '')) return false;
  const p = predicateOf(k.predicate);
  if (p?.sensitive !== 'health' || p.slug === 'doctor') return true;
  let first = i;
  while (isCapital(written[first - 1]) && !BEFORE_A_NAME.has(written[first - 1]?.toLowerCase() ?? ''))
    first--;
  return (
    BEFORE_A_NAME.has(written[first - 1]?.toLowerCase() ?? '') ||
    AFTER_A_NAME.has(written[i + 1]?.toLowerCase() ?? '')
  );
}

/** The parts of a value that are long enough to mean one thing only, as "12 Elm Street" does. */
const partsOf = (value: string): string[] =>
  value.split(/[;:\n()]|,(?!\d)/).filter((part) => {
    const words = (part.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).filter((w) => !isStop(w.toLowerCase()));
    return words.length >= LONG_PART && words.some((w) => isCapital(w) && !FILLER.includes(w.toLowerCase()));
  });

const STREETS: Readonly<Record<string, string>> = {
  ...{
    street: 'st',
    road: 'rd',
    avenue: 'ave',
    lane: 'ln',
    drive: 'dr',
    square: 'sq',
    straße: 'str',
    strasse: 'str',
  },
};
/** "Lindenstrasse 5" and "Lindenstr. 5" are one house, and so are "Elm Street" and "Elm St.". */
const asStreets = (text: string): string =>
  plain(text)
    .replace(/(straße|strasse|str\.?)(?![\p{L}\p{N}])/gu, 'str')
    .replace(/(?<!\p{L})\p{L}+(?!\p{L})/gu, (word) => STREETS[word] ?? word);

/**
 * A street with the number of the house, in either order, as "27 Lindenweg" and "Lindenweg 27". With four digits only at
 * the head of an address: elsewhere it is the number of a town, which says no more than the town.
 */
function housesIn(value: string): string[] {
  const parts = value.split(/[;:\n()]|,(?!\d)/).map((part) => part.trim());
  return parts.flatMap((part, n) => {
    const [, before, after] = /^(\d{1,4}\s?\p{L}?)\s+(\D+)$/u.exec(part) ?? [];
    const [, front, behind] = /^(\D+?)\s+(\d{1,4}\s?\p{L}?)$/u.exec(part) ?? [];
    const [street, house] = [(after ?? front)?.trim() ?? '', (before ?? behind)?.trim() ?? ''];
    if (house.replace(/\D/g, '').length === 4 && (n > 0 || parts.length === 1)) return [];
    // "the farm at Hill Farm Lane 2": what is written before the name of the street is no part of it.
    const name = /(?:\p{Lu}[\p{L}\p{M}.'’-]*\s*)+$/u.exec(front ?? '')?.[0].trim() ?? street;
    return [...new Set([street, name])]
      .filter(isStreet)
      .map(asStreets)
      .flatMap((x) => [plain(`${x} ${house}`), plain(`${house} ${x}`)]);
  });
}
/** Not "Flat 3" and not "House 12". */
const isStreet = (name: string): boolean =>
  (name.match(/[\p{L}\p{M}]+/gu) ?? []).some(
    (w) =>
      isCapital(w) &&
      w.length > 2 &&
      ![FILLER, KEPT_AS.address, INSIDE].some((list) => list.includes(w.toLowerCase())),
  );
const INSIDE: readonly string[] =
  'flat apartment unit floor room suite building block door gate wohnung haus etage'.split(' ');

const PHONE = 7;
const LONG_NUMBER = 6;
/** At home a number of a phone is written with a 0 in the place of the code of its country. */
const abroad = (digits: string): string => digits.replace(/^0(?!0)/, '');
/** A number of a phone is the same one with and without the code of its country. */
const isSameNumber = (a: string, b: string): boolean =>
  a === b ||
  [
    [a, b],
    [abroad(a), abroad(b)],
  ].some(([x = '', y = '']) => Math.min(x.length, y.length) >= PHONE && (x.endsWith(y) || y.endsWith(x)));

const DATE = /(?<!\d)(?:\d{4}([-/.])\d{1,2}\1\d{1,2}|\d{1,2}([-/.])\d{1,2}\2\d{4})(?!\d)/g;
/** How much of a medicine: too common to be told apart by it. */
const AMOUNT = /\d[\d.,]*\s?(?:mg|mcg|µg|g|ml|iu|units?|tablets?|pills?|drops?)(?![\p{L}\p{N}])/giu;
const SCALED = /(\d[\d.,]*)\s?(k|thousand|grand|million|billion)(?![\p{L}\p{N}])/giu;
const SCALES: Readonly<Record<string, number>> = { million: 1e6, billion: 1e9 };

interface SaidNumber {
  digits: string;
  /** The text before and behind it, and the sentence that it stands in. */
  before: string;
  behind: string;
  sentence: string;
}
const blank = (x: string): string => ';'.repeat(x.length);
/** "120,000.00", "120.000,00" and "120 000,00": before the last two digits stands another mark than between the groups. */
const WITH_CENTS = /^\d{1,3}([.,\s])\d{3}(?:\1\d{3})*(?!\1)[.,]\d{2}$/;
const IN_GROUPS = /\d[.,]\d{3}(?!\d)/;
/** Without its cents, so that a sum is the same one with them. A number of a phone has no such groups and no currency. */
function withoutCents(n: string, before: string, behind: string): string {
  const isMoney = /^[\d.,\s]*\d[.,]\d{2}$/.test(n) && (CURRENCY_BEFORE.test(before) || CURRENCY.test(behind));
  return WITH_CENTS.test(n) || isMoney ? n.slice(0, -3) : n;
}
/** Every number of four digits or more, however they are grouped. No year, no date and no dose. */
function numbersSaid(given: string, whole = given): SaidNumber[] {
  const found: { digits: string; at: number; end: number; isYear?: boolean }[] = [];
  const [text, about] = [given.normalize('NFKC'), whole.normalize('NFKC')];
  const left = text
    .replace(DATE, blank)
    .replace(AMOUNT, blank)
    .replace(SCALED, (all: string, n: string, scale: string, at: number) => {
      const isDecimal = /^\d+[.,]\d{1,2}$/.test(n);
      const amount = Number(isDecimal ? n.replace(',', '.') : n.replace(/\D/g, ''));
      const digits = String(Math.round(amount * (SCALES[scale.toLowerCase()] ?? 1e3)));
      found.push({ digits, at, end: at + all.length });
      return blank(all);
    });
  for (const run of left.matchAll(/\d(?:[\d\s().,/-]*\d)?/g))
    for (const x of [run, ...run[0].matchAll(/\S+/g)]) {
      const at = run.index + (x === run ? 0 : x.index);
      const end = at + x[0].length;
      const amount = withoutCents(
        x[0],
        left.slice(Math.max(0, at - AROUND), at),
        left.slice(end, end + AROUND),
      );
      // "+44 (0)20 …": that 0 is dialled at home only.
      const digits = amount.replace(/(?<=\d\s?)\(0\)/, '').replace(/\D/g, '');
      const isYear = /^(?:19|20)\d\d$/.test(digits) && amount === x[0] && !IN_GROUPS.test(amount);
      found.push({ digits, at, end, isYear });
    }
  const sentences = sentencesOf(about);
  const sentenceAt = (at: number): string => {
    let end = 0;
    return sentences.find((s) => (end += s.length) > at) ?? '';
  };
  return found
    .filter(({ digits, isYear }) => digits.length >= 4 && isYear !== true)
    .map(({ digits, at, end }) => ({
      ...{ digits, sentence: sentenceAt(at) },
      ...{ before: about.slice(Math.max(0, at - AROUND), at), behind: about.slice(end, end + AROUND) },
    }));
}
const AROUND = 40;

const CURRENCY =
  /^\s*(?:[$€£¥]|(?:usd|eur|gbp|chf|dollars?|euros?|pounds?|francs?|franken|libras?|dólares|dollari|sterline)(?!\p{L}))/iu;
const CURRENCY_BEFORE = /(?:[$€£¥]|(?<!\p{L})(?:usd|eur|gbp|chf))\s*$/iu;
/** "a year", "/month", "im Monat", "al mes", "par an". */
const A_PERIOD =
  /^(?:\s*(?:[$€£¥]|\p{L}+))?\s*(?:\/|(?<!\p{L})(?:an?|per|each|every|im|pro|al|par|por|all|ao)[\s'’])\s*(?:years?|annum|months?|weeks?|hours?|jahr|monat|año|mes|an|mois|anno|mese|ano|mês|jaar|maand)(?!\p{L})/iu;

/** Whether it says how many of something there are: "85000 rows", "120000 new members". */
function isCount(n: SaidNumber): boolean {
  if (CURRENCY.test(n.behind) || CURRENCY_BEFORE.test(n.before)) return false;
  const [, first = '', second = ''] = /^\s+(\p{L}+)(?:\s+(\p{L}+))?/u.exec(n.behind.toLowerCase()) ?? [];
  if (COUNTED.includes(first)) return true;
  return COUNTED.includes(second) && !isStop(first) && !FILLER.includes(first);
}

/** An amount of money is that one beside a word of what it is kept as. Any other long number is what it is anywhere. */
function numberSaid(k: Kept, said: Said): Grade {
  const key = headOf(k);
  const isMoney = predicateOf(k.predicate)?.sensitive === 'money' && key !== 'bank';
  const grade: Grade = { anywhere: null, shown: null };
  for (const own of numbersSaid(k.value))
    for (const n of said.numbers) {
      if (!isSameNumber(own.digits, n.digits)) continue;
      const isAmount = isMoney || CURRENCY.test(own.behind) || CURRENCY_BEFORE.test(own.before);
      if (isAmount && isCount(n)) continue;
      const isSure = isAmount
        ? said.isAboutIn(n.sentence)(key) || (A_PERIOD.test(own.behind) && A_PERIOD.test(n.behind))
        : own.digits.length >= LONG_NUMBER || said.isAbout(key);
      const says = isSure ? 'sure' : 'maybe';
      if (own.digits.length >= LONG_NUMBER && grade.anywhere !== 'sure') grade.anywhere = says;
      if (grade.shown !== 'sure') grade.shown = says;
    }
  return grade;
}

/** Of the words of a text: which stand in it only inside a longer name, and which are written small beside capitals. */
function writtenIn(text: string, stemsOfText: readonly string[]): Pick<Said, 'inNames' | 'small'> {
  const words = [...text.normalize('NFC').matchAll(/[\p{L}\p{N}\p{M}]+/gu)];
  if (words.length !== stemsOfText.length) return { inNames: new Set(), small: new Set() };
  const isFirst = (i: number): boolean => {
    const at = words[i]?.index ?? 0;
    return i === 0 || /[.!?:\n"“„«]\s*$/u.test(text.normalize('NFC').slice(0, at));
  };
  const stands = (i: number): boolean => i in words && isCapital(words[i]?.[0]) && !isFirst(i);
  const where = Map.groupBy(stemsOfText.keys(), (i) => stemsOfText[i] ?? '');
  const only = (is: (i: number) => boolean): Set<string> =>
    new Set([...where].filter(([, at]) => at.every(is)).map(([stem]) => stem));
  const usesCapitals = words.some((w) => isCapital(w[0]));
  return {
    inNames: only((i) => stands(i) && (stands(i - 1) || stands(i + 1))),
    small: usesCapitals ? only((i) => !isCapital(words[i]?.[0])) : new Set(),
  };
}

const squeezed = (text: string): string =>
  text
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s./-]+/g, '');
/** Numbers of papers, which have letters in them. */
const codesIn = (value: string): string[] =>
  (value.normalize('NFKC').match(/[\p{Lu}\d]+(?:[ ./-][\p{Lu}\d]+)*|[\p{Ll}\d]*\d[\p{Ll}\d]*/gu) ?? [])
    .map(squeezed)
    .filter((c) => c.length >= LONG_NUMBER && /\p{L}/u.test(c) && c.replace(/\D/g, '').length >= 4);
