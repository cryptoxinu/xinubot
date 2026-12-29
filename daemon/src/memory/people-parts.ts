import type { EntityNameSource, Json, Labels, Origin } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Handle } from '../connectors/shared/handles.ts';
import { unionLabels } from '../store/tx.ts';
import {
  type Entry,
  type KnownHandle,
  accountsOf,
  entriesIn,
  isAmong,
  isOfCard,
  isSame,
  joined,
  knownIn,
  lateOf,
  without,
} from './people-handles.ts';
import { type Called, areBothGiven, calledBy, isGiven, nameOfBoth, rank, sourceIn } from './people-names.ts';

/**
 * Several records who are one person. Each stays what it was, and a join says only who belongs together. What holds of all
 * of them, what a split makes, and whether the owner has seen all that it rests on, are worked out here from the same record
 * and nowhere else: the owner reads it first, and then it is done.
 */

/** What the owner, or a bot, has said of somebody. */
export interface Said {
  audience: string | null;
  audienceConfirmed: boolean;
  voicePin: string | null;
}
/** How each address book calls somebody, by its account. */
export type CardNames = Readonly<Record<string, string>>;

/** One record as it was by itself, with what its own sources have told since. */
export interface Original extends Said {
  /** Empty: somebody new, of whom there is no record yet. */
  id: string;
  name: string;
  /** On whose word they are called so. */
  origin: Origin;
  /** Whose the name was before an address book named them. */
  beforeCard: Origin | null;
  entries: Entry[];
  cardNames: CardNames;
  labels: Labels;
}
/** What was said of several who were one already. Each field holds by itself. */
export interface Word {
  field: 'name' | 'audience' | 'voice';
  /** Of a name: whose stands, by its id. */
  value: string | null;
  /** Of whom it was said, and those of them who are still together. */
  of: string[];
  /** Whose record was at hand when the owner said it, and with whom it stays. Nothing: it came of a join by itself. */
  by?: string;
}
export interface Group {
  /** The first one is at hand: all of them are known by its id. */
  all: Original[];
  /** The oldest first. */
  words: Word[];
  /** Of whom nobody wrote down what they were before a join of long ago. */
  unsure: string[];
  /** Those who were one person each before another one was joined to them, by their ids. The oldest first. */
  bonds: string[][];
}
export const alone = (one: Original): Group => ({ all: [one], words: [], unsure: [], bonds: [] });
export const headOf = ({ all }: Group): Original => {
  const [first] = all;
  if (first === undefined) throw new Error('a person without a record');
  return first;
};
const idsOf = (g: Group): string[] => g.all.map((x) => x.id);

// -- What holds of all of them

/** One answer, and of whom. */
interface Answer {
  value: string | null;
  isConfirmed: boolean;
  isOfAll: boolean;
}
/** The newest word on each of them, or what was said of each alone. */
function answersOf(g: Group, field: 'audience' | 'voice'): Answer[] {
  const seen = new Set<string>();
  const words = g.words.toReversed().filter((w) => {
    // Whoever is in a later word is in it with all of an earlier one.
    if (w.field !== field || w.of.some((id) => seen.has(id))) return false;
    for (const id of w.of) seen.add(id);
    return true;
  });
  return g.all.flatMap((x) => {
    const word = words.find((w) => w.of.includes(x.id));
    if (word === undefined) {
      const isAudience = field === 'audience';
      const [value, isConfirmed] = isAudience ? [x.audience, x.audienceConfirmed] : [x.voicePin, true];
      return [{ value, isConfirmed, isOfAll: g.all.length === 1 }];
    }
    const isFirst = g.all.find((y) => word.of.includes(y.id)) === x;
    const { value, of } = word;
    return isFirst ? [{ value, isConfirmed: value !== null, isOfAll: of.length === g.all.length }] : [];
  });
}
const distinct = (all: readonly Answer[]): string[] => [
  ...new Set(all.flatMap((x) => (x.isConfirmed && x.value !== null ? [x.value] : []))),
];
/**
 * One answer beside another one's voice would be neither of the two that the owner gave. What they have said of all of them
 * together holds all the same.
 */
function saidOf(g: Group): Said & { isDivided: boolean; answers: string[] } {
  const [audiences, voices] = [answersOf(g, 'audience'), answersOf(g, 'voice')];
  const [answers, pins] = [distinct(audiences), distinct(voices)];
  const isDivided = answers.length > 1 || pins.length > 1;
  const isOpen = (all: readonly Answer[]): boolean => isDivided && all[0]?.isOfAll !== true;
  const told = audiences.find((x) => x.value !== null)?.value ?? null;
  const audience = isOpen(audiences) ? null : (answers[0] ?? told);
  return {
    ...{ isDivided, answers, audience, audienceConfirmed: audience !== null && answers.includes(audience) },
    voicePin: isOpen(voices) ? null : (pins[0] ?? null),
  };
}
/** Two answers leave neither, and that is over: a third one who comes has an answer again. */
export function settled(g: Group): Group {
  if (!saidOf(g).isDivided) return g;
  const open = (['audience', 'voice'] as const).filter((field) => answersOf(g, field)[0]?.isOfAll !== true);
  return { ...g, words: [...g.words, ...open.map((field) => ({ field, value: null, of: idsOf(g) }))] };
}

const calledOf = (x: Original): Called => calledBy(x, x.entries);
/** Whose name stands. Of several that the owner gave it is the one that they chose. */
function namedBy(g: Group): Original {
  const given = g.all.filter((x) => isGiven(calledOf(x)));
  const chosen = g.words.findLast((w) => w.field === 'name' && given.some((x) => x.id === w.value));
  return (
    given.find((x) => x.id === chosen?.value) ??
    g.all.reduce((a, b) => (nameOfBoth(calledOf(a), calledOf(b)).isTheirs ? b : a))
  );
}

const isBelowCards = (o: Origin): boolean => rank(o) < rank('imported');
/** What holds of them without a book is what holds of the least known of them. The word of the owner holds by itself. */
function beforeOfAll({ all }: Group): Origin | null {
  const [one, ...more] = all;
  if (more.length === 0) return one?.beforeCard ?? null;
  if (all.some((x) => x.origin === 'owner') || all.every((x) => isBelowCards(x.origin))) return null;
  const were = all.flatMap((x) => (isBelowCards(x.origin) ? [x.origin] : (x.beforeCard ?? [])));
  return were.sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** All of them as one person. */
export function wholeOf(g: Group): Original {
  const { id } = headOf(g);
  const { name, origin } = namedBy(g);
  const { audience, audienceConfirmed, voicePin } = saidOf(g);
  const labels = g.all.map((x) => x.labels).reduce(unionLabels);
  const entries = entriesOf(g);
  return {
    ...{ id, name, origin, beforeCard: beforeOfAll(g), audience, audienceConfirmed, voicePin },
    // An address that came after the join tells nothing of who had it.
    entries: [...entries.filter((e) => e.late !== true), ...entries.filter((e) => e.late === true)].map((e) =>
      lateOf(e, false),
    ),
    cardNames: Object.fromEntries(g.all.toReversed().flatMap((x) => Object.entries(x.cardNames))),
    labels: { ...labels, untrusted: origin === 'untrusted' },
  };
}
/** An address of somebody, with where it comes from. */
export interface SourcedHandle extends KnownHandle {
  source?: EntityNameSource;
}
/** The addresses of all of them, in the order of `wholeOf`. */
export const sourcedOf = (g: Group): SourcedHandle[] =>
  wholeOf(g).entries.map((e) => {
    const source = whereFrom(g, e);
    return { ...knownIn(e), ...(source === undefined ? {} : { source }) };
  });
function whereFrom(g: Group, e: Entry): EntityNameSource | undefined {
  if (e.given === true) return 'owner';
  if (isOfCard(e)) return 'address_book';
  const one = g.all.find((x) => isAmong(x.entries, e));
  const origin = one?.beforeCard ?? one?.origin;
  // A book has named them, and this address stands on no card of it.
  return origin === undefined || origin === 'imported' ? undefined : sourceIn(origin);
}
const entriesOf = (g: Group): Entry[] => g.all.map((x) => x.entries).reduce(joined);

/**
 * All that is known of them and that anything here is worked out from. Whoever decides on somebody names it, so a word, an
 * address, the source of a name or a card that has changed since is found, in whichever record it stands.
 */
export const stateOf = (g: Group): string => sha256Hex(JSON.stringify(g)).slice(0, 32);

// -- Two who are one

export interface Joined {
  group: Group;
  /** What the owner had said of them, where it is not one answer. */
  divided: string[] | null;
}
const bondsOf = (g: Group): string[][] => (g.all.length > 1 ? [...g.bonds, idsOf(g)] : []);
/** `name`: whose stands where the owner gave each of the two one. Without it, that of the one at hand. */
export function joinedOf(into: Group, from: Group, name: 'into' | 'from' = 'into'): Joined {
  const [mine, theirs] = [namedBy(into), namedBy(from)];
  const g: Group = {
    all: [...into.all, ...from.all],
    words: [...into.words, ...from.words],
    unsure: [...into.unsure, ...from.unsure],
    bonds: [...bondsOf(into), ...bondsOf(from)],
  };
  const chosen = name === 'from' ? theirs : mine;
  const both: Group = areBothGiven(calledOf(mine), calledOf(theirs))
    ? { ...g, words: [...g.words, { field: 'name', value: chosen.id, of: idsOf(g) }] }
    : g;
  const { isDivided, answers } = saidOf(both);
  return { group: settled(both), divided: isDivided ? answers : null };
}

/** The owner says it of somebody. Of several who are one it is said of all of them, and what each was before stays. */
export function withWord(g: Group, field: 'audience' | 'voice', value: string | null): Group {
  const [one, ...more] = g.all;
  if (one !== undefined && more.length === 0) return { ...g, all: [saying(one, field, value)] };
  const by = headOf(g).id;
  const isOver = (w: Word): boolean => w.field === field && w.by === by && w.of.length === g.all.length;
  return { ...g, words: [...g.words.filter((w) => !isOver(w)), { field, value, of: idsOf(g), by }] };
}
/** The owner takes back who they said somebody is. `before`: what a bot had taken one who is by themself for. */
export function withoutWord(g: Group, said: string, before: string | null): Group {
  const at = g.words.findLastIndex((w) => w.field === 'audience');
  if (at >= 0 && g.words[at]?.value === said) return { ...g, words: g.words.toSpliced(at, 1) };
  // It was said before they were joined to anybody.
  const all = g.all.map((x) =>
    x.audienceConfirmed && x.audience === said ? { ...x, audience: before, audienceConfirmed: false } : x,
  );
  return { ...g, all };
}
const saying = (x: Original, field: Word['field'], value: string | null): Original =>
  field === 'audience'
    ? { ...x, audience: value, audienceConfirmed: value !== null }
    : field === 'voice'
      ? { ...x, voicePin: value }
      : x;

// -- One who is two

/** Those of `g` who are among these, with the words that stay with them. */
function onlyOf(g: Group, all: readonly Original[]): Group {
  const isIn = (id: string): boolean => all.some((x) => x.id === id);
  const words = g.words.flatMap((w): Word[] => {
    const of = w.of.filter(isIn);
    if (w.field === 'name') return w.value !== null && isIn(w.value) ? [{ ...w, of }] : [];
    // What came of a join is over with it, and what the owner has said goes with the one of whom they said it.
    const stays = w.by === undefined ? of.length === w.of.length : isIn(w.by);
    return stays ? [{ ...w, of }] : [];
  });
  // Said of one of them alone it is what holds of that one.
  const own = all.map((x) =>
    words
      .filter((w) => w.of.length === 1 && w.of[0] === x.id)
      .reduce((now, w) => saying(now, w.field, w.value), x),
  );
  const bonds = g.bonds.map((of) => of.filter(isIn)).filter((of) => of.length > 1 && of.length < all.length);
  const left: Group = {
    ...{ all: own, words: words.filter((w) => w.of.length > 1) },
    ...{ unsure: g.unsure.filter(isIn), bonds },
  };
  return own.length === 1 ? { ...alone(ownOf(own)), unsure: left.unsure } : settled(left);
}
/** Of one who is by themself again every address is theirs. */
const ownOf = ([x]: readonly Original[]): Original => {
  if (x === undefined) throw new Error('nobody is left');
  return { ...x, entries: x.entries.map((e) => lateOf(e, false)) };
};
/** Without these. Null: nobody is left. */
export function lessOf(g: Group, gone: readonly string[]): Group | null {
  const all = g.all.filter((x) => !gone.includes(x.id));
  const [first] = all;
  if (first === undefined) return null;
  if (all.length === g.all.length) return g;
  // The owner has said it of one person, and that one is still there.
  const words = g.words.map((w) => (w.by !== undefined && gone.includes(w.by) ? nextOf(w, gone) : w));
  return onlyOf({ ...g, words }, all);
}
const nextOf = (w: Word, gone: readonly string[]): Word => {
  const by = w.of.find((id) => !gone.includes(id));
  return by === undefined ? w : { ...w, by };
};

export interface Parts {
  /** The one at hand, who keeps the id. */
  stays: Group;
  /** The first one has no id where nobody had these addresses for themself. */
  goes: Group;
  /** The addresses that the owner picked are those of the one who stays. */
  isTurned: boolean;
}
/** The addresses by which a record is told from the others. One that several have, or that came later, tells nothing. */
function tellingOf(g: Group, x: Original): Entry[] {
  const own = x.entries.filter((e) => e.late !== true);
  const others = g.all.filter((y) => y !== x).flatMap((y) => y.entries.filter((e) => e.late !== true));
  const only = without(own, others);
  return only.length > 0 ? only : own;
}

/** Those whose last address went to somebody else. Their name and what the owner has said of them is all there is of them. */
export const bareOf = (g: Group): Original[] =>
  g.all.length > 1 ? g.all.filter((x) => x.entries.length === 0) : [];
/** With whom somebody without an address was one before the others came: they go where that one goes. */
function besideOf(g: Group, bare: Original): Original | undefined {
  const near = [...g.bonds, idsOf(g)]
    .filter((of) => of.includes(bare.id))
    .sort((a, b) => a.length - b.length)
    .map((of) => g.all.find((x) => of.includes(x.id) && x.entries.length > 0));
  return near.find((x) => x !== undefined);
}

/**
 * Who has what after `picked` was parted from the rest. Each record goes with its own addresses, whichever of the two the
 * owner picked, and has again all that was its own. One whose addresses are on both sides stays with the one at hand, and the
 * others of it are of somebody new. An address that came later goes with the side on which it was put. Somebody without an
 * address goes with whom they were one before, except where the owner picked them by themself (`named`, their ids), or picked
 * every address and so left only them.
 */
export function partedOf(g: Group, picked: readonly Handle[], named: readonly string[] = []): Parts {
  const now = wholeOf(g);
  const rest = without(now.entries, picked);
  const theirs = now.entries.filter((h) => isAmong(picked, h));
  const head = headOf(g);
  const isWithin = (x: Original, side: readonly Handle[]): boolean => {
    const telling = tellingOf(g, x);
    return telling.length > 0 && without(telling, side).length === 0;
  };
  const goesWith = (x: Original, side: readonly Entry[]): boolean => {
    if (x.entries.length > 0) return isWithin(x, side);
    if (named.includes(x.id)) return side === theirs;
    if (rest.length === 0) return side === rest;
    const other = besideOf(g, x);
    return other !== undefined && isWithin(other, side);
  };
  const isTurned = goesWith(head, theirs);
  const [going, staying] = isTurned ? [rest, theirs] : [theirs, rest];
  // In the order in which they came, so that several who were one before they came here are again who they were.
  const leaving = g.all.filter((x) => x !== head && goesWith(x, going));
  const remaining = g.all.filter((x) => !leaving.includes(x));
  const side = (all: readonly Original[], mine: readonly Entry[], others: readonly Entry[]): Group => {
    const theirsToo = g.all.filter((x) => !all.includes(x)).flatMap((x) => x.entries);
    return onlyOf(g, sharedOut(all, { now, mine, others, theirsToo }));
  };
  const somebody: Original = {
    ...{ ...now, id: '', entries: going, cardNames: namesFor(now.cardNames, going, staying) },
    ...{ ...newName(now, going, staying), audience: null, audienceConfirmed: false, voicePin: null },
  };
  return {
    ...{ isTurned, stays: side(remaining, staying, going) },
    goes: leaving.length === 0 ? alone(somebody) : side(leaving, going, staying),
  };
}

/**
 * How somebody new is called, of whom the owner says that they are not the one who had these addresses until now. So the name
 * of that one is not theirs. A book names them that has cards of them alone, and else the address stands there until somebody
 * does.
 */
function newName(
  now: Original,
  going: readonly Entry[],
  staying: readonly Entry[],
): Pick<Original, 'name' | 'origin' | 'beforeCard'> {
  const theirs = accountsOf(going).filter((account) => !accountsOf(staying).includes(account));
  const [named] = theirs.flatMap((account) => now.cardNames[account] ?? []);
  const { origin, beforeCard } = now;
  if (named === undefined) return { name: going[0]?.value ?? now.name, origin, beforeCard };
  return { name: named, origin: 'imported', beforeCard: isBelowCards(origin) ? origin : beforeCard };
}

/** Gives each of these records those of `mine` that are its own, and the others to the first of them. */
function sharedOut(
  all: readonly Original[],
  o: { now: Original; mine: readonly Entry[]; others: readonly Entry[]; theirsToo: readonly Entry[] },
): Original[] {
  const { now, mine, others, theirsToo } = o;
  const had = all.flatMap((x) => x.entries);
  // One that a record of the other side had too is known from the cards of both.
  const whole = (e: Entry): Entry =>
    isAmong(theirsToo, e) ? lateOf(mine.find((m) => isSame(m, e)) ?? e, e.late === true) : e;
  const more = without(mine, had).map((e) => lateOf(e, true));
  return all.map((x, i) => {
    const kept = x.entries.filter((e) => isAmong(mine, e)).map(whole);
    const came = i === 0 ? more : [];
    const entries = [...kept, ...came];
    const books = accountsOf(came);
    const names = Object.entries(now.cardNames).filter(([account]) => books.includes(account));
    const isWhole = kept.length === x.entries.length;
    const own = isWhole ? x.cardNames : namesFor(x.cardNames, entries, others);
    const sources = now.labels.privateSources.filter((s) => books.includes(s));
    return {
      ...{ ...x, entries, name: nameFor(x, entries), cardNames: { ...Object.fromEntries(names), ...own } },
      labels: { ...x.labels, privateSources: [...new Set([...x.labels.privateSources, ...sources])] },
    };
  });
}
/** Where an address stands in the place of a name, it is one that they have. */
export const nameFor = (x: Original, entries: readonly Entry[]): string => {
  const isTheirs = (all: readonly Entry[]): boolean => all.some((e) => e.value === x.name);
  return isTheirs(x.entries) && !isTheirs(entries) ? (entries[0]?.value ?? x.name) : x.name;
};
/** Which books name whom after a split. One whose cards have addresses of the others alone has never named these. */
export function namesFor(names: CardNames, mine: readonly Entry[], others: readonly Entry[]): CardNames {
  const [here, there] = [accountsOf(mine), accountsOf(others)];
  return Object.fromEntries(
    Object.entries(names).filter(([account]) => here.includes(account) || !there.includes(account)),
  );
}

// -- As they are kept

/** The words of the one at hand by itself, beside what holds of all of them. */
export interface OwnRecord {
  name: string;
  handles: Json[];
  cardNames: CardNames;
}
/** The rest of it, and who belongs together, in the order in which they came. */
export interface JoinState extends Said {
  origin: Origin;
  beforeCard: Origin | null;
  labels: Labels;
  /** The others. */
  of: string[];
  words: Word[];
  unsure: string[];
  /** Not in a record from before it was kept. */
  bonds?: string[][];
}
export const entriesFrom = (handles: readonly Json[]): Entry[] => entriesIn(JSON.stringify(handles));
