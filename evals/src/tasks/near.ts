/** A number that an answer has to tell, with the thing that it is the number of. */
export interface Fact {
  n: number;
  of: RegExp;
  /** Another number that is true of the same thing: what it was before. */
  was?: number;
}
type Mark = { at: number; end: number } & ({ n: number } | { of: Fact });
type Pair = [n: number, of: Fact | undefined];

const IN_WORDS = [
  ...['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'],
  'twelve',
];
/** The number by itself: not in a date, a time, a longer number, a name such as L-150 or a share of a hundred. */
const written = (n: number): string => {
  const word = IN_WORDS[n];
  const figures = `(?<![\\w.,:-])${n}(?!\\d|[.,:-](?!00?\\b)\\d|\\s?%)`;
  return word === undefined ? figures : `${figures}|\\b${word}\\b`;
};
const ownNumbers = ({ n, was }: Fact): number[] => (was === undefined ? [n] : [n, was]);

/** Where the numbers and the things stand in a text, in their order. */
function marksIn(text: string, facts: readonly Fact[]): Mark[] {
  const places = (what: string): { at: number; end: number }[] =>
    [...text.matchAll(new RegExp(what, 'gi'))].map((m) => ({ at: m.index, end: m.index + m[0].length }));
  return [
    ...[...new Set(facts.flatMap(ownNumbers))].flatMap((n) => places(written(n)).map((p) => ({ ...p, n }))),
    ...facts.flatMap((of) => places(of.of.source).map((p) => ({ ...p, of }))),
  ].sort((a, b) => a.at - b.at);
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
const plain = (text: string): string =>
  text.replaceAll(/\[([^\]]*)\]\([^)]*\)/g, (_, words: string) => (/\d/.test(words) ? ' ' : words));

/**
 * The facts that a text tells, each number of its own thing. None at all when somewhere a thing has the number of another:
 * each part of a sentence is read by itself, and the whole of it where a part has a number and no thing.
 */
export function toldIn(text: string, facts: readonly Fact[]): ReadonlySet<Fact> {
  const read = plain(text)
    .split(SENTENCES)
    .map((sentence): Fact[] | null => {
      const marks = marksIn(sentence, facts);
      if (numbersOf(marks).length === 0 || thingsOf(marks).length === 0) return [];
      const parts = sentence
        .split(CLAUSES)
        .map((part) => marksIn(part, facts))
        .filter((part) => numbersOf(part).length > 0)
        .map(readIn);
      return parts.includes(null) ? readIn(marks) : parts.flatMap((p) => p ?? []);
    });
  return new Set(read.includes(null) ? [] : read.flatMap((r) => r ?? []));
}
