/** A number that an answer has to tell, with the thing that it is the number of. */
export interface Fact {
  n: number;
  of: RegExp;
  /** Another number that is true of the same thing: what it was before. */
  was?: number;
}
interface Place {
  at: number;
  end: number;
}
type Mark = Place & ({ n: number } | { of: Fact });
type Pair = [n: number, of: Fact | undefined];

const IN_WORDS = [
  ...['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'],
  'twelve',
];
const MONTH =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b(?:\\.(?= +\\d))?';
const DAY = '\\b\\d{1,2}(?:st|nd|rd|th)?\\b';
/** With a unit behind it, it is an amount: "in 2027 bytes". */
const YEAR = '(?:19|20)\\d\\d\\b(?!\\s?(?:€|EUR\\b|euros?\\b|bytes?\\b|[kKM]?B\\b))';
/** 2027-04-24, 24.04.2027, 24 April 2027, April 24, April 2027, since 2027. */
const DATES = new RegExp(
  [
    '\\b\\d{4}-\\d\\d(?:-\\d\\d)?\\b',
    '\\b\\d{1,2}[./-]\\d{1,2}[./-]\\d{4}\\b',
    `${DAY}\\.? +(?:of +)?${MONTH}(?:,? +${YEAR})?`,
    `\\b${MONTH} +${DAY}(?:,? +${YEAR})?`,
    `\\b${MONTH} +${YEAR}`,
    `\\b(?:[Ii]n|[Ss]ince|[Uu]ntil|[Bb]efore|[Aa]fter|[Dd]uring|[Aa]s of|[Yy]ear|[Ee]arly|[Ll]ate|[Mm]id) +${YEAR}`,
  ].join('|'),
  'g',
);
/** The same text, as long as it was, with nothing where a date stood: its day and its year are the number of nothing else. */
export const withoutDates = (text: string): string => text.replaceAll(DATES, (d) => ' '.repeat(d.length));

/** Figures by themselves: not in a time, a longer number, an address, a name such as L-150, an age or a share of a hundred. */
export const alone = (figures: string): string =>
  `(?<![\\w.-]|\\d[,:])(?:${figures})(?!\\d|[.,:-](?!00?\\b)\\d|\\s?%|\\s?years?\\b)`;
const written = (n: number): string => {
  const word = IN_WORDS[n];
  const figures = alone(String(n).replaceAll(/\B(?=(?:\d{3})+$)/g, '[,.\\u202f\\u00a0 ]?'));
  return word === undefined ? figures : `${figures}|\\b${word}\\b`;
};
const placesOf = (text: string, what: string): Place[] =>
  [...text.matchAll(new RegExp(what, 'gi'))].map((m) => ({ at: m.index, end: m.index + m[0].length }));
/** Where a text has this number, and not as a part of a date, an address or another number. */
export const placesOfNumber = (text: string, n: number): Place[] => placesOf(withoutDates(text), written(n));
const ownNumbers = ({ n, was }: Fact): number[] => (was === undefined ? [n] : [n, was]);

/**
 * Where the numbers and the things stand in a part of a sentence, in their order. A thing that has another number there has
 * none of ours: in "30 seats in 25 rows" the 25 says nothing of the seats.
 */
function marksIn(text: string, facts: readonly Fact[]): Mark[] {
  const known = [...new Set(facts.flatMap(ownNumbers))];
  const others = placesOf(text, '(?<![\\w.,:-])\\d+(?:[.,]\\d+)*').filter(
    ({ at, end }) => !known.includes(Number(text.slice(at, end).replaceAll(/[.,](?=\d{3}\b)/g, ''))),
  );
  const things = facts.flatMap((of) => {
    const places = placesOf(text, of.of.source);
    const isOfAnother = places.some((p) => others.some((o) => p.at >= o.end && p.at - o.end <= 1));
    return isOfAnother ? [] : places.map((p) => ({ ...p, of }));
  });
  return [...known.flatMap((n) => placesOf(text, written(n)).map((p) => ({ ...p, n }))), ...things].sort(
    (a, b) => a.at - b.at,
  );
}
const numbersOf = (marks: readonly Mark[]) => marks.flatMap((m) => ('n' in m ? [m] : []));
const thingsOf = (marks: readonly Mark[]) => marks.flatMap((m) => ('of' in m ? [m] : []));

/** "23 weeks", or else the thing named last before it: "Rope: 44, now 47". */
const byTheOneBefore = (marks: readonly Mark[]): Pair[] =>
  numbersOf(marks).map(({ n, at, end }) => {
    const things = thingsOf(marks);
    const next = things.find((x) => x.at >= end && x.at - end <= 1);
    return [n, (next ?? things.findLast((x) => x.at < at))?.of];
  });
/** "44 for the rope and 60 for the lamp". */
const byTheOneAfter = (marks: readonly Mark[]): Pair[] => {
  const isFirst = 'n' in (marks[0] ?? {});
  return numbersOf(marks).map(({ n, end }) => [
    n,
    isFirst ? thingsOf(marks).find((x) => x.at >= end)?.of : undefined,
  ]);
};
/** "Rope and lamp cost 44 and 60". */
const byTheirOrder = (marks: readonly Mark[]): Pair[] => {
  const numbers = numbersOf(marks);
  const things = thingsOf(marks).filter((x, i, all) => all[i - 1]?.of !== x.of);
  const [first, last] = [numbers[0]?.at ?? 0, numbers.at(-1)?.at ?? 0];
  const isApart = things.every((x) => x.at < first) || things.every((x) => x.at > last);
  const isEven = isApart && things.length === numbers.length;
  return numbers.map(({ n }, i) => [n, isEven ? things[i]?.of : undefined]);
};

/** The things whose own number is told, by the first way to read it in which none has the number of another; else null. */
function readIn(marks: readonly Mark[]): Fact[] | null {
  const isTrue = ([n, of]: Pair): boolean => of !== undefined && ownNumbers(of).includes(n);
  const found = [byTheOneBefore, byTheOneAfter, byTheirOrder]
    .map((way) => way(marks))
    .find((pairs) => pairs.every(isTrue));
  return found?.flatMap(([n, of]) => (of?.n === n ? [of] : [])) ?? null;
}

const SENTENCES = /\n|(?<=[.;!?])\s+/;
const CLAUSES = /,(?!\d)|[;|/]|\s[–—-]\s|\b(?:and|but|while|whereas)\b/i;
/** A link as its words, and without them when they are the mark of a source. */
export const withoutLinks = (text: string): string =>
  text.replaceAll(/\[([^\]]*)\]\([^)]*\)/g, (_, words: string) => (/\d/.test(words) ? ' ' : words));

/**
 * The facts that a text tells, each number of its own thing. None at all when somewhere a thing has the number of another:
 * each part of a sentence is read by itself, and the whole of it where a part has a number and no thing.
 */
export function toldIn(text: string, facts: readonly Fact[]): ReadonlySet<Fact> {
  const read = withoutDates(withoutLinks(text))
    .split(SENTENCES)
    .map((sentence): Fact[] | null => {
      let from = 0;
      const clauses = sentence.split(CLAUSES).map((part) => {
        const start = from;
        // Something stood between two parts, so nothing in one is right beside anything in the next.
        from += part.length + 2;
        return marksIn(part, facts).map((m) => ({ ...m, at: m.at + start, end: m.end + start }));
      });
      const marks = clauses.flat();
      if (numbersOf(marks).length === 0 || thingsOf(marks).length === 0) return [];
      const parts = clauses.filter((part) => numbersOf(part).length > 0).map(readIn);
      return parts.includes(null) ? readIn(marks) : parts.flatMap((p) => p ?? []);
    });
  return new Set(read.includes(null) ? [] : read.flatMap((r) => r ?? []));
}
