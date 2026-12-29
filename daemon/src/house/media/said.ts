import type { HouseView } from '@xinu/proto';
import en from '../../../../shared/grammar/media.en.json' with { type: 'json' };
import { languageOf } from '../commands.ts';
import { type Language, type Words, wordsOf } from '../grammar.ts';
import { shownText } from '../model.ts';
import { Names } from '../names.ts';

/** What a sentence about music asks for. `same`: as was just asked for, or what plays now, somewhere else as well. */
export type MediaWish =
  | { do: 'play' | 'pause' | 'radio' | 'next' | 'same' | 'alone' }
  | { do: 'step'; by: number }
  /** Something that they have saved in the app of the maker, by the name that they said. */
  | { do: 'favourite'; name: string }
  | { do: 'volume'; to: number };
export interface MediaSaid {
  wish: MediaWish;
  /** The speakers of the place that was named. Null: none was. */
  place: string[] | null;
  isEverywhere: boolean;
  /** "Next" by itself can mean anything. It is about music where music was just spoken of. */
  isLoose: boolean;
  /** "Turn it up" has no word for sound: it can be the heating or a lamp just as well. */
  isVague?: true;
}

/** A sentence of these is short. */
const MAX_WORDS = 16;
const joined = (words: Words): string => words.join(' ');

/** What the owner asks of the speakers, with every word of it accounted for. Null: it says something else, or more. */
export function mediaSaid(text: string, view: HouseView, speakers: ReadonlySet<string>): MediaSaid | null {
  const l = languageOf('en');
  const given = l.tidy(wordsOf(text));
  if (given.length === 0 || given.length > MAX_WORDS) return null;
  const plain = withoutManners(given, l);
  if (plain === null) return null;
  const { words, isAlso } = plain;
  const names = new Names(view, l);
  const whole = wishOf(words, l);
  if (whole !== null) {
    const isVague = whole.do === 'step' && l.of(en.vague).has(joined(sized(words, l).rest));
    const isLoose = isVague || l.of(en.loose).has(joined(words));
    return { ...{ wish: whole, place: null, isEverywhere: false, isLoose }, ...(isVague ? { isVague } : {}) };
  }
  const found: MediaSaid[] = [];
  for (let at = 0; at < words.length; at++) {
    const [front, back] = [words.slice(0, at), words.slice(at)];
    for (const [head, where] of at === 0
      ? [[front, back] as const]
      : [[front, back] as const, [back, front] as const]) {
      const place = placeOf(where, names, l, speakers);
      if (place === null) continue;
      const rest = head[0] === ',' ? head.slice(1) : head;
      const isAlong = (isAlso && l.of(en.along).has(joined(rest))) || l.of(en.there).has(joined(rest));
      const wish = isAlong ? ({ do: 'same' } as const) : wishOf(rest, l);
      // "Pause the kitchen" is said, and "next the kitchen" is not.
      if (wish === null || (place.isBare && wish.do !== 'pause' && wish.do !== 'play')) continue;
      found.push({ wish, place: place.parts, isEverywhere: place.isEverywhere, isLoose: false });
    }
  }
  // "Set the volume in the kitchen to 80": the place stands before the number.
  for (let at = 1; found.length === 0 && at < words.length - 1; at++)
    for (let end = at + 1; end < words.length; end++) {
      const place = placeOf(words.slice(at, end), names, l, speakers);
      const wish = place === null ? null : volumeOf([...words.slice(0, at), ...words.slice(end)], l);
      if (place === null || wish === null || place.isBare) continue;
      found.push({ wish, place: place.parts, isEverywhere: place.isEverywhere, isLoose: false });
    }
  // Of two readings the one that takes the longer name for a place comes first, and they mostly mean the same.
  const ways = new Set(found.map((f) => JSON.stringify(f)));
  return ways.size === 1 ? (found[0] ?? null) : null;
}

/** A name that they may have saved, and where it is to play. */
export interface NameSaid extends Pick<MediaSaid, 'place' | 'isEverywhere'> {
  name: string;
}
/**
 * "Play Dinner Jazz in the kitchen": each way to read a name in it, the whole of it first, as a name can have a place in
 * it too. Whether anything is called so only the speakers can say.
 */
export function namesSaid(text: string, view: HouseView, speakers: ReadonlySet<string>): NameSaid[] {
  const l = languageOf('en');
  const plain = withoutManners(l.tidy(wordsOf(text)), l);
  if (plain === null || plain.words.length > MAX_WORDS) return [];
  const begins = l.of(en.start).at(plain.words, 0);
  if (begins === 0) return [];
  const names = new Names(view, l);
  const from = l.of(en.from);
  const bare = (words: Words): Words => words.slice(0, words.length - from.atEnd(words));
  const all = bare(plain.words.slice(begins));
  const said = (words: Words, at: Pick<NameSaid, 'place' | 'isEverywhere'>): NameSaid[] => {
    const name = shownText(joined(bare(words)));
    return name === '' ? [] : [{ name, ...at }];
  };
  const cuts = all.map((_, i) => i).slice(1);
  return [
    ...said(all, { place: null, isEverywhere: false }),
    ...cuts.flatMap((at) => {
      const place = placeOf(all.slice(at), names, l, speakers);
      if (place === null || place.isBare) return [];
      return said(all.slice(0, at), { place: place.parts, isEverywhere: place.isEverywhere });
    }),
  ];
}

const SPOTIFY = 'spotify';
/** "Pause Spotify", "play jazz on Spotify": the same without its name. Null where it is not named. */
export function withoutSpotify(text: string): string | null {
  const words = wordsOf(text);
  const at = words.indexOf(SPOTIFY);
  if (at < 0) return null;
  const isBefore = (w: string | undefined): boolean => w !== undefined && en.by.includes(w);
  let from = at;
  while (isBefore(words[from - 1])) from -= 1;
  return [...words.slice(0, from), ...words.slice(at + (words[at + 1] === 'app' ? 2 : 1))].join(' ');
}

/** Without what only makes it polite. Null for a question that asks for nothing. `isAlso`: "... too", "also ...". */
function withoutManners(given: Words, l: Language): { words: string[]; isAlso: boolean } | null {
  const { greet, please, wish, ask, ask_end: askEnd, end, and } = l.g;
  let words = [...given];
  const isQuestion = words.at(-1) === '?';
  if (isQuestion) words.pop();
  let [asks, isAlso] = [false, false];
  for (let was = -1; was !== words.length;) {
    was = words.length;
    const also = l.of(en.also);
    const behind = also.atEnd(words);
    if (behind > 0 && behind < words.length) [words, isAlso] = [words.slice(0, -behind), true];
    const before = also.at(words, 0);
    if (before > 0 && before < words.length) [words, isAlso] = [words.slice(before), true];
    const asked = l.of(ask).at(words, 0);
    if (asked > 0 && asked < words.length) [words, asks] = [words.slice(asked), true];
    for (const list of [greet, please, wish, and]) {
      const n = l.of(list).at(words, 0);
      if (n > 0 && n < words.length) words = words.slice(n);
    }
    const last = l.of(askEnd).atEnd(words);
    if (isQuestion && last > 0 && last < words.length) [words, asks] = [words.slice(0, -last), true];
    const more = l.of(end).atEnd(words);
    if (more > 0 && more < words.length) words = words.slice(0, -more);
    if (words.at(-1) === ',') words = words.slice(0, -1);
  }
  return isQuestion && !asks ? null : { words, isAlso };
}

interface Place {
  parts: string[];
  isEverywhere: boolean;
  /** Its name stands there with no "in". */
  isBare: boolean;
}
/** Only the speakers count: "in the kitchen" is no word about its lamps. */
function placeOf(words: Words, names: Names, l: Language, speakers: ReadonlySet<string>): Place | null {
  if (words.length === 0) return null;
  const only = (ids: readonly string[]): string[] => ids.filter((id) => speakers.has(id));
  if (l.of(en.everywhere).has(joined(words)))
    return { parts: [...speakers], isEverywhere: true, isBare: false };
  const inside = l.of(l.g.in).at(words, 0);
  const rest = words.slice(inside);
  if (rest.length === 0) return null;
  const isPlace = names.isPlace(words);
  const room = names.place(words);
  const named = room === null && inside > 0 ? names.resolve(rest) : null;
  const parts = only(
    room ?? (named !== null && 'parts' in named && named.how !== 'everything' ? named.parts : []),
  );
  return parts.length === 0 ? null : { parts, isEverywhere: false, isBare: !isPlace && inside === 0 };
}

function wishOf(words: Words, l: Language): MediaWish | null {
  const said = joined(words);
  if (said === '') return null;
  const is = (list: readonly string[]): boolean => l.of(list).has(said);
  if (is(en.same)) return { do: 'same' };
  if (is(en.next)) return { do: 'next' };
  if (is(en.alone)) return { do: 'alone' };
  return stepOf(words, l) ?? volumeOf(words, l) ?? playOf(words, l);
}
/** "Quieter", "a bit louder", "turn it down a lot". */
function stepOf(words: Words, l: Language): MediaWish | null {
  const { rest, size } = sized(words, l);
  const said = joined(rest);
  if (l.of(en.quieter).has(said)) return { do: 'step', by: -size };
  return l.of(en.louder).has(said) ? { do: 'step', by: size } : null;
}
/** By how much, and the words without that. */
function sized(words: Words, l: Language): { rest: Words; size: number } {
  let [rest, size] = [words, 2];
  for (const [list, n] of [
    [en.a_bit, 1],
    [en.much, 3],
  ] as const) {
    const [front, back] = [l.of(list).at(rest, 0), l.of(list).atEnd(rest)];
    if (front > 0 || back > 0) [rest, size] = [front > 0 ? rest.slice(front) : rest.slice(0, -back), n];
  }
  return { rest, size };
}
function volumeOf(words: Words, l: Language): MediaWish | null {
  const rest = words.slice(0, -l.of(en.percent).atEnd(words) || undefined);
  const n = rest.at(-1) ?? '';
  if (!/^\d{1,3}$/.test(n) || Number(n) > 100 || !l.of(en.volume).has(joined(rest.slice(0, -1)))) return null;
  return { do: 'volume', to: Number(n) };
}
/** A verb with what it is about: "play the radio", "turn the music off", "pause", and "the radio" by itself. */
function playOf(words: Words, l: Language): MediaWish | null {
  // "Turn off the kitchen" and "turn it on" are about a lamp as well, so only some verbs need no word for music.
  const thing = (w: Words, verb = ''): 'radio' | 'music' | null => {
    const said = joined(w);
    if (l.of(en.radio).has(said)) return 'radio';
    const isEnough = l.of(en.clear).has(verb) && (said === '' || l.of(en.it).has(said));
    return isEnough || l.of(en.music).has(said) ? 'music' : null;
  };
  const begins = (what: 'radio' | 'music' | null): MediaWish | null =>
    what === null ? null : { do: what === 'radio' ? 'radio' : 'play' };
  const ends = l.of(en.end).at(words, 0);
  const verb = joined(words.slice(0, Math.max(ends, l.of(en.begin).at(words, 0))));
  if (ends > 0) return thing(words.slice(ends), verb) === null ? null : { do: 'pause' };
  const begin = l.of(en.begin).at(words, 0);
  if (begin > 0) return begins(thing(words.slice(begin), verb));
  const turn = l.of(en.turn).at(words, 0);
  const [on, off] = [l.of(en.on).atEnd(words), l.of(en.off).atEnd(words)];
  if (turn > 0 && on + off > 0 && words.length > turn + on + off) {
    const what = thing(words.slice(turn, -(on + off)));
    return what === null ? null : off > 0 ? { do: 'pause' } : begins(what);
  }
  return l.of(en.radio).has(joined(words)) ? { do: 'radio' } : null;
}
