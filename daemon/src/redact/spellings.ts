/*
 * How a value may be written once more by somebody who repeats it. What went into the vault goes out of all that was made
 * of it, and a bot that says "Marigold it is" or "4471, got it" has written the same secret.
 */

export interface Place {
  start: number;
  end: number;
}

const DIGITS: Readonly<Record<string, string>> = {
  ...{ zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7' },
  ...{ eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12', thirteen: '13', fourteen: '14' },
  ...{ fifteen: '15', sixteen: '16', seventeen: '17', eighteen: '18', nineteen: '19' },
  ...{ null: '0', eins: '1', zwei: '2', zwo: '2', drei: '3', vier: '4', fünf: '5', sechs: '6', sieben: '7' },
  ...{ acht: '8', neun: '9', zehn: '10', elf: '11', zwölf: '12' },
  ...{ cero: '0', uno: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5', seis: '6', siete: '7', ocho: '8' },
  ...{ nueve: '9', diez: '10', once: '11', doce: '12' },
};
const TENS: Readonly<Record<string, string>> = {
  ...{ twenty: '2', thirty: '3', forty: '4', fifty: '5', sixty: '6', seventy: '7', eighty: '8', ninety: '9' },
};
const TIMES: Readonly<Record<string, number>> = { double: 2, triple: 3, doppel: 2, doble: 2 };
/** How speech names a sign, which another writer sets as the sign itself or leaves out. */
const SIGNS =
  /^(?:dash|hyphen|underscore|dot|point|period|hash|pound|star|asterisk|space|minus|bindestrich|punkt|raute|guion|punto)$/;

interface Atom extends Place {
  /** Letters in small ones, or the figures that a word for a number stands for. */
  said: string;
}

const GROUP = /\d+|\p{L}[\p{L}\p{M}]*/gu;
/** The words and the numbers of a text from a place on, one after another, a number in words as its figures. */
function* atomsFrom(text: string, from = 0): Generator<Atom> {
  const form = new RegExp(GROUP);
  form.lastIndex = from;
  const read = (): Atom | undefined => {
    const m = form.exec(text);
    return m === null ? undefined : { said: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length };
  };
  for (let a = read(), next = read(); a !== undefined; a = next, next = read()) {
    const digit = DIGITS[next?.said ?? ''];
    const near = next !== undefined && /^[ -]$/.test(text.slice(a.end, next.start)) ? next : undefined;
    const tens = TENS[a.said];
    const times = TIMES[a.said];
    let isPair = false;
    if (tens !== undefined) {
      isPair = near !== undefined && digit !== undefined && digit.length === 1 && digit !== '0';
      yield isPair
        ? { said: `${tens}${digit ?? ''}`, start: a.start, end: near?.end ?? a.end }
        : { ...a, said: `${tens}0` };
    } else if (times !== undefined && near !== undefined && (digit ?? near.said).length === 1) {
      isPair = true;
      yield { said: (digit ?? near.said).repeat(times), start: a.start, end: near.end };
    } else yield { ...a, said: DIGITS[a.said] ?? a.said };
    if (isPair) next = read();
  }
}

/** What may stand between two groups of one value: "88 30", "88-30", "8, 8, 3, 0". A colon makes a time of it. */
const JOINS = /^(?:[ \t]*[-–_*#/·][ \t]*|[ \t]{1,3}|, )?$/;

/** Everything but letters and figures is how a value is set, and no part of what it says. */
const keyOf = (value: string): string =>
  [...atomsFrom(value)]
    .filter((a) => !SIGNS.test(a.said))
    .map((a) => a.said)
    .join('');

const LEAST_MARKED = 4;
/**
 * A value that no other word of a conversation is by chance: it has a figure, or signs and capitals inside, as nobody
 * writes a word. Any other one can be an ordinary word, a name or a small number, and then it is only the place where it
 * was given that makes it a secret.
 */
export function isMarked(value: string): boolean {
  const said = keyOf(value);
  if ((said.match(/[\p{L}\d]/gu) ?? []).length < LEAST_MARKED) return false;
  const inside = value.trim().slice(1, -1);
  return (
    /\d/.test(value) ||
    /\d{4}/.test(said) ||
    /[^\p{L}\p{M}\d\s.,;:!?'’"()-]/u.test(inside) ||
    /\p{Ll}\p{Lu}/u.test(value) ||
    /\p{L}[.!?]\p{L}/u.test(value)
  );
}

const FIGURES_ALONE = 6;
/**
 * A marked value that also stands nowhere by chance in the other conversations of a space. `4471` there is a price, a
 * year or the number of an order, and only a word beside it says that it is the code.
 */
export const isUnique = (value: string): boolean =>
  isMarked(value) && !new RegExp(`^\\d{0,${FIGURES_ALONE - 1}}$`).test(keyOf(value));

const escaped = (s: string): string => s.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&');
const isInWord = (a: string | undefined, b: string | undefined): boolean =>
  /[\p{L}\d]/u.test(a ?? '') && /[\p{L}\d]/u.test(b ?? '');

/** The words as they are, in small or in capital letters, as words of their own: `4471` is no part of `44718`. */
function wordForWord(words: string): (text: string) => Place[] {
  const form = new RegExp(escaped(words.trim()).replace(/\s+/g, '\\s+'), 'giu');
  return (text) =>
    [...text.matchAll(form)].flatMap((m) => {
      const end = m.index + m[0].length;
      const isPart = isInWord(text[m.index - 1], m[0][0]) || isInWord(m[0].at(-1), text[end]);
      return isPart ? [] : [{ start: m.index, end }];
    });
}

/** Where a group can stand that a value begins with. Most of a long text is passed over with it. */
function startsOf(first: string): RegExp {
  const known = STARTS.get(first);
  if (known !== undefined) return known;
  const words = Object.entries({ ...DIGITS, ...TENS })
    .filter(([, figures]) => figures.startsWith(first))
    .map(([word]) => word);
  const spoken = /\d/.test(first) ? [...words, ...Object.keys(TIMES)] : Object.keys(TIMES);
  const form = new RegExp(
    `(?<![\\p{L}\\p{M}])(?:${spoken.join('|')})|${boundary(first)}${escaped(first)}`,
    'giu',
  );
  STARTS.set(first, form);
  return form;
}
/** One for each letter and figure, so no more of a value stays here. */
const STARTS = new Map<string, RegExp>();
const boundary = (c: string): string => (/\d/.test(c) ? '(?<!\\d)' : '(?<![\\p{L}\\p{M}])');

/** Where the groups of a text together say what the value says, however they are set. */
function inOtherGroups(text: string, key: string): Place[] {
  const out: Place[] = [];
  let until = 0;
  for (const { index } of text.matchAll(startsOf(key.slice(0, 1)))) {
    if (index < until) continue;
    let said = '';
    let before: Atom | undefined;
    let groups = 0;
    for (const a of atomsFrom(text, index)) {
      if (before !== undefined && !JOINS.test(text.slice(before.end, a.start))) break;
      if (++groups > MOST_GROUPS || (before === undefined && SIGNS.test(a.said))) break;
      before = a;
      if (SIGNS.test(a.said)) continue;
      said += a.said;
      if (!key.startsWith(said)) break;
      if (said.length < key.length) continue;
      const isPart = isInWord(text[index - 1], text[index]) || isInWord(text[a.end - 1], text[a.end]);
      if (!isPart) out.push({ start: index, end: a.end });
      until = a.end;
      break;
    }
  }
  return out;
}
const MOST_GROUPS = 60;

/**
 * Whether the text stops inside of the value: what is written next could make its last words the beginning of it. A word
 * that the text ends with can still grow, so it is taken for one that fits.
 */
export function stopsIn(text: string, words: string): boolean {
  if (words.trim() === '') return false;
  if (stopsWordForWord(text, words)) return true;
  if (!isMarked(words)) return false;
  const key = keyOf(words);
  return [...text.matchAll(startsOf(key.slice(0, 1)))].some(({ index }) => stopsInGroups(text, index, key));
}

/** The same for the words as they are. Letters are held for the same by the rule of `wordForWord`, so `ς` is a `σ` here too. */
function stopsWordForWord(text: string, words: string): boolean {
  // A sign that was cut in two at the end says nothing yet.
  const said = flat(text).replace(/[\uD800-\uDBFF]$/, '');
  const value = flat(words.trim());
  const first = new RegExp(escaped(String.fromCodePoint(value.codePointAt(0) ?? 0)), 'giu');
  first.lastIndex = Math.max(0, said.length - value.length);
  return [...said.matchAll(first)].some(({ index }) => {
    if (isInWord(said[index - 1], said[index])) return false;
    // Of the value there is more behind it.
    return new RegExp(`^${escaped(said.slice(index))}[^]`, 'iu').test(value);
  });
}
const flat = (s: string): string => s.replaceAll(/\s+/g, ' ');

/** The same for its groups from this place on, however they are set. */
function stopsInGroups(text: string, from: number, key: string): boolean {
  let said = '';
  let end = from;
  let groups = 0;
  for (const a of atomsFrom(text, from)) {
    if (groups > 0 && !JOINS.test(text.slice(end, a.start))) return false;
    if (++groups > MOST_GROUPS) return false;
    end = a.end;
    if (text.length - end <= 1 && /^[ -]?$/.test(text.slice(end))) return true;
    if (SIGNS.test(a.said)) {
      if (said === '') return false;
      continue;
    }
    said += a.said;
    if (said.length >= key.length || !key.startsWith(said)) return false;
  }
  return said !== '' && JOIN_BEGUN.test(text.slice(end));
}
/** What can still become one of the `JOINS`. */
const JOIN_BEGUN = /^(?:[ \t]*[-–_*#/·]?[ \t]*|, ?)$/;

/**
 * Every place where the value stands, in any of its usual spellings. A value that can be an ordinary word is looked for
 * word for word, with any capitals: its letters in other groups are other words.
 */
export const placesIn = (text: string, words: string): Place[] => finderOf(words)(text);
/** The same for many texts, with the work on the value done once. */
export function finderOf(words: string): (text: string) => Place[] {
  if (words.trim() === '') return () => [];
  const same = wordForWord(words);
  if (!isMarked(words)) return same;
  const key = keyOf(words);
  return (text) => {
    const [as, others] = [same(text), inOtherGroups(text, key)];
    const more = others.filter((o) => !as.some((s) => s.start < o.end && o.start < s.end));
    return [...as, ...more].sort((a, b) => a.start - b.start);
  };
}
