import { countryOf, townOfCode, townOfName } from './towns.ts';
import { folded } from './values.ts';

// The places of a booking: which town one names, in whatever language, and whether two of them are the same.

/** Without its accents, as many a booking writes it. */
const bare = (name: string): string => folded(name).normalize('NFD').replaceAll(/\p{M}/gu, '');

/** What people call the same thing at each town. */
const SAME_WORDS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    airport: 'airport aeroport aeroporto aeropuerto flughafen luchthaven',
    station: 'station bahnhof gare estacion estacao stazione',
    'central station': 'hauptbahnhof hbf',
    central: 'central centrale centraal',
    centre: 'centre center centro zentrum centrum',
  }).flatMap(([word, all]) => all.split(' ').map((x) => [x, word.split(' ')] as const)),
);
/** They stand beside the name of a town and say nothing of it. */
const NO_TOWN = new Set([
  ...SAME_WORDS.keys(),
  ...['terminal', 'international', 'intl', 'city', 'downtown', 'the', 'at', 'in', 'of', 'desk', 'arrivals'],
  ...['departures', 'north', 'south', 'east', 'west', 't'],
]);
const saysNoTown = (word: string): boolean => NO_TOWN.has(bare(word));
/** `Aeropuerto de Málaga`. */
const LINKS = new Set(['de', 'di', 'do', 'da', 'del', 'of', 'the']);
const MOST_WORDS = 4;

const isCountry = (name: string): boolean => countryOf(name) !== null;
interface Part {
  /** As it is written, without its figures. */
  text: string;
  /** The town by the one name that it has here, and what stands behind it. */
  name: string;
  /** The town, when a list knows it. */
  town: string | null;
  /** Nothing stands behind the town. */
  isWhole: boolean;
}
/** The town that begins here, by its longest name. */
function townAt(words: readonly string[], from: number): { town: string; length: number } | null {
  for (let length = Math.min(MOST_WORDS, words.length - from); length > 0; length -= 1) {
    const town = townOfName(words.slice(from, from + length).join(' '));
    if (town !== null) return { town, length };
  }
  return null;
}
function partFrom(text: string): Part {
  const code = townOfCode(text);
  if (code !== null) return { text, name: code, town: code, isWhole: true };
  const words = folded(text).split(' ');
  const found = townAt(words, 0);
  if (found === null) return { text, name: bare(text), town: null, isWhole: false };
  const rest = words.slice(found.length).map(bare);
  return { text, name: [found.town, ...rest].join(' '), town: found.town, isWhole: rest.length === 0 };
}
/** `Lisbon Airport (LIS), Portugal` is Lisbon twice. The line of a street with its number names no town. */
function partsOf(place: string): Part[] {
  const all = place.split(/[,;()/|\n]|\s[-–—]\s/u).flatMap((part): Part[] => {
    const words = part.split(/\s+/).filter((w) => w !== '');
    if (
      words.length > 1 &&
      words.some((w) => /^\d{1,3}\p{L}?$/u.test(w)) &&
      !words.some((w) => /\d{4}/.test(w))
    )
      return words.every((w) => /\d/.test(w) || saysNoTown(w)) ? [] : streetless(words);
    const own = words.filter((w) => !/\d/.test(w) && !saysNoTown(w));
    if (own.length > 1 && LINKS.has(folded(own[0] ?? '')) && words.some(saysNoTown)) own.shift();
    return own.length === 0 ? [] : [partFrom(own.join(' '))];
  });
  // A town that has the name of its country, such as Singapore, is all that there is.
  const towns = all.filter((x) => !isCountry(folded(x.text)));
  return towns.length > 0 ? towns : all;
}
/** `Lisbon Terminal 1` is Lisbon, and `Rua Augusta 12` is no town. */
const streetless = (words: readonly string[]): Part[] => {
  const at = words.findIndex(saysNoTown);
  return at <= 0 ? [] : [partFrom(words.slice(0, at).join(' '))];
};
/** `lisbon` and `lisbon portela`: one begins with all the words of the other. `york` and `new york` are two. */
const isSamePart = (a: Part, b: Part): boolean =>
  a.name === b.name ||
  (!(a.isWhole && b.isWhole) && (a.name.startsWith(`${b.name} `) || b.name.startsWith(`${a.name} `)));
export const sharesPlace = (a: string, b: string): boolean => {
  const of = partsOf(b);
  return partsOf(a).some((x) => of.some((y) => isSamePart(x, y)));
};
/** The country at the end of a place, by its code. */
function countryIn(place: string): string | null {
  const parts = folded(place).split(/\s*,\s*/);
  return parts.length > 1 ? countryOf(parts.at(-1) ?? '') : null;
}
/** Two names of which no list here knows both. In another country it is another town. */
export function couldBeOneTown(a: string, b: string): boolean {
  const [x, y] = [partsOf(a), partsOf(b)];
  const isKnown = (parts: readonly Part[]): boolean => parts.some((p) => p.town !== null);
  if (x.length === 0 || y.length === 0 || (isKnown(x) && isKnown(y))) return false;
  const [here, there] = [countryIn(a), countryIn(b)];
  return here === null || there === null || here === there;
}

/**
 * Keep the words and numbers that distinguish desks, streets and terminals in the same town. The town and what every town has
 * are named by one word in all languages.
 */
function locationOf(place: string): { words: string; country: string | null } {
  const country = countryIn(place);
  const code = place.trim();
  const byCode = townOfCode(code);
  if (byCode !== null) return { words: `${byCode} ${folded(code)}`, country };
  const parts = folded(place).split(/\s*,\s*/);
  if (country !== null) parts.pop();
  const words = parts
    .join(' ')
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((w) => w !== '');
  const [kinds, rest]: [string[], string[]] = [[], []];
  for (let at = 0; at < words.length;) {
    const found = townAt(words, at);
    if (found !== null) {
      rest.push(found.town);
      at += found.length;
      continue;
    }
    const word = bare(words[at] ?? '');
    at += 1;
    if (LINKS.has(word)) continue;
    // `Flughafen Lissabon` and `Lisbon Airport` have another order.
    for (const same of SAME_WORDS.get(word) ?? [word])
      (same === 'airport' || same === 'station' ? kinds : rest).push(same);
  }
  return { words: [...kinds, ...rest].join(' '), country };
}

/** A shorter mention cannot erase details. Adding them alone does not mean the booking moved. */
export function placeChange(now: string, next: string): 'keep' | 'fill' | 'move' {
  const before = locationOf(now);
  const after = locationOf(next);
  if (after.words === '') return 'keep';
  if (before.words === '') return 'fill';
  if (before.country !== null && after.country !== null && before.country !== after.country) return 'move';
  if (before.words === after.words) return 'keep';
  if (sharesPlace(now, next)) {
    if (` ${before.words} `.includes(` ${after.words} `)) return 'keep';
    if (` ${after.words} `.includes(` ${before.words} `)) return 'fill';
  }
  return 'move';
}
/** What a journey to there is called. */
export function townOf(place: string): string | null {
  const all = partsOf(place);
  return (all.findLast((x) => !/^[A-Z]{3}$/.test(x.text)) ?? all.at(-1))?.text ?? null;
}
