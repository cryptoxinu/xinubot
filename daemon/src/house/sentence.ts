import type { HousePart } from '@xinu/proto';
import { canBeOn, contactOf, isOfNow, isOn, isWatched, isWordless, stateOf, wayOf } from './model.ts';
import { RECONNECTING, degrees, isAsked, listed, thing } from './words.ts';
import { outsideName } from '../policy/outside-name.ts';

// The one sentence above the rooms. `HouseSum` of the apps says the same in the same order, for the time in which it
// knows less than the house: `proto/fixtures/house-table.json` holds the two against each other (R-537, point 5).

type Said = Pick<HousePart, 'name' | 'nameBy' | 'kind' | 'abilities' | 'state' | 'reach' | 'asked'>;

/** So many things are named. The others are counted. */
const NAMED = 3;

interface Worry {
  is: 'unsure' | 'blank' | 'jammed' | 'silent' | 'open' | 'unlocked';
  parts: Said[];
}

/** It answers and has no word on how it is. */
const isBlank = (p: Said): boolean => p.reach === 'unconfirmed' && isWordless(p);
/** Something that may stand open. A sensor that says nothing may be the one on a window. */
const isEntry = (p: Said): boolean =>
  wayOf(p.kind) !== undefined || contactOf(p.state) !== undefined || (p.kind === 'sensor' && isBlank(p));

/**
 * What is not in order with the ways into the house, the gravest first: a lock that nobody knows about, then what
 * stands open, then what is unlocked, and then the other ways that nobody knows about.
 */
export function worriesOf(parts: readonly Said[]): Worry[] {
  const [locks, others] = [true, false].map((yes) => parts.filter((p) => (p.kind === 'lock') === yes)) as [
    Said[],
    Said[],
  ];
  const answers = (p: Said): boolean => isOfNow(p.reach);
  const lockOf = (p: Said) => stateOf(p.state, 'lock')?.value;
  const isEntryBlank = (p: Said): boolean => isEntry(p) && isBlank(p);
  const isUnsure = (p: Said): boolean => p.reach === 'unconfirmed' && !isBlank(p);
  const isSilent = (p: Said): boolean => p.reach === 'no_answer' && isEntry(p);
  const silent = parts.filter(isSilent);
  const [isLockSilent, isLockBlank] = [locks.some(isSilent), locks.some(isBlank)];
  const worries: Worry[] = [
    { is: 'unsure', parts: [...locks, ...others].filter(isUnsure) },
    { is: 'blank', parts: isLockBlank ? [...locks, ...others].filter(isEntryBlank) : [] },
    { is: 'jammed', parts: locks.filter((p) => answers(p) && lockOf(p) === 'jammed') },
    { is: 'silent', parts: isLockSilent ? silent : [] },
    { is: 'open', parts: others.filter((p) => answers(p) && isOpen(p)) },
    { is: 'unlocked', parts: locks.filter((p) => answers(p) && lockOf(p) === 'unlocked') },
    { is: 'blank', parts: isLockBlank ? [] : others.filter(isEntryBlank) },
    { is: 'silent', parts: isLockSilent ? [] : silent },
  ];
  return worries.filter((w) => w.parts.length > 0);
}
const coverOf = (p: Said): { position?: number; moving?: boolean } =>
  (stateOf(p.state, 'cover')?.value ?? {}) as { position?: number; moving?: boolean };
/** A garage door or a gate that is not all the way down or is on its way, and a door or a window with a sensor. */
const isOpen = (p: Said): boolean =>
  wayOf(p.kind) === 'cover'
    ? coverOf(p).position !== 0 || coverOf(p).moving === true
    : contactOf(p.state) === false;

/** "Locked" is said of locks that say that word themselves, while every way into the house is known and shut. */
function lockedOf(parts: readonly Said[]): Said[] {
  const locks = parts.filter((p) => p.kind === 'lock');
  const isShut =
    locks.every((p) => stateOf(p.state, 'lock')?.value === 'locked') &&
    parts.every((p) => !isEntry(p) || isOfNow(p.reach));
  return isShut && worriesOf(parts).length === 0 ? locks : [];
}

export function sentence(parts: readonly Said[]): string {
  // Nothing says anything now: what fell silent is the way to all of it.
  const isGone = parts.some((p) => p.reach === 'lost' || p.reach === 'away');
  if (isGone && !parts.some((p) => isOfNow(p.reach))) return RECONNECTING;
  const worries = worriesOf(parts);
  const silent = parts.filter((p) => p.reach === 'no_answer');
  const asked = parts.find((p) => p.asked !== undefined);
  // A lamp, a valve or a blind that has no word on how it is. What may stand open is a worry.
  const blank = parts.filter((p) => isBlank(p) && !isEntry(p) && p !== asked);
  const said: string[] = [];
  // A door that nobody knows about stands alone: no lamp and no temperature matters beside it.
  const isAlone = worries[0]?.is === 'unsure' || worries[0]?.is === 'blank';
  if (!isAlone) said.push(...countOf(parts));
  const onItsWay =
    asked?.asked === undefined ? [] : [isAsked({ ...asked, ...asked.asked, name: called(asked) })];
  for (const w of worries) {
    // What is on its way is said as that, in the place of what it is until then.
    const own = w.parts.filter((p) => p !== asked);
    if (own.length > 0) said.push(wordsOf({ ...w, parts: own }, parts, silent));
    if (own.length < w.parts.length) said.push(...onItsWay.splice(0));
  }
  said.push(...onItsWay);
  const locked = asked === undefined ? lockedOf(parts) : [];
  if (locked.length > 0) said.push(`${named(locked)} ${areOf(locked)} locked.`);
  if (!isAlone && blank.length > 0) said.push(doNotSay(blank));
  if (!isAlone && silent.length > 0 && !worries.some((w) => w.is === 'silent'))
    said.push(doNotAnswer(silent));
  if (!isAlone && silent.length + blank.length === 0 && worries.length < 2) said.push(...insideOf(parts));
  if (said.length > 0) return said.join(' ');
  return parts.every((p) => isOfNow(p.reach)) ? 'Everything answers.' : RECONNECTING;
}

function wordsOf({ is, parts }: Worry, all: readonly Said[], silent: readonly Said[]): string {
  const [first] = parts;
  const isOne = parts.length === 1;
  switch (is) {
    case 'unsure':
      return isOne && first?.kind === 'lock' && all.filter((p) => p.kind === 'lock').length === 1
        ? 'The lock did not confirm. Check the door.'
        : `${named(parts)} did not confirm. Check ${isOne ? 'it' : 'them'}.`;
    case 'blank':
      return isOne
        ? `${named(parts)} does not say how it is. Check it.`
        : `${named(parts)} do not say how they are. Check them.`;
    case 'silent':
      return doNotAnswer(silent);
    case 'open':
      return `${named(parts)} ${areOf(parts)} ${isOne && first !== undefined && coverOf(first).moving === true ? 'moving' : 'open'}.`;
    case 'jammed':
    case 'unlocked':
      return `${named(parts)} ${areOf(parts)} ${is}.`;
  }
}

const areOf = (parts: readonly Said[]): string => (parts.length === 1 ? 'is' : 'are');
/** "The front door and the back door". A name that a device gave itself is its own word, and stands in quotation marks. */
function named(parts: readonly Said[]): string {
  const names = parts.map((p) => (p.nameBy === 'device' ? called(p) : thing(p.name, p.kind)));
  const [first = '', ...rest] = names.slice(0, NAMED);
  const more = parts.length - NAMED;
  return listed([
    first,
    ...rest.map((n) => n.replace(/^The /, 'the ')),
    ...(more > 0 ? [`${more} more`] : []),
  ]);
}

function countOf(parts: readonly Said[]): string[] {
  const hasOne = parts.some((p) => isOn(p) || (isOfNow(p.reach) && stateOf(p.state, 'power') !== undefined));
  if (!hasOne) return [];
  const on = parts.filter(isOn).length;
  // Nobody knows whether something is on that has no word on it.
  if (on === 0 && parts.some((p) => isBlank(p) && canBeOn(p))) return [];
  return [on === 0 ? 'Nothing is on.' : on === 1 ? '1 thing is on.' : `${on} things are on.`];
}

export const called = (p: Pick<Said, 'name' | 'nameBy'>): string =>
  p.nameBy === 'device' ? `“${outsideName(p.name)}”` : p.name;
function doNotSay(blank: readonly Said[]): string {
  const [first] = blank;
  return blank.length === 1 && first !== undefined
    ? `${called(first)} does not say how it is.`
    : `${blank.length} things do not say how they are.`;
}
/** Each way that is silent by its name, and the rest by their number. */
function doNotAnswer(silent: readonly Said[]): string {
  const [first] = silent;
  if (silent.length === 1 && first !== undefined) return `${called(first)} does not answer.`;
  const ways = silent.filter((p) => isWatched(p)).slice(0, NAMED);
  if (ways.length === 0) return `${silent.length} things do not answer.`;
  const more = silent.length - ways.length;
  const rest = more === 0 ? [] : [more === 1 ? '1 other thing' : `${more} other things`];
  return `${listed([...ways.map(called), ...rest])} do not answer.`;
}

/** One room does not speak for all of them. */
function insideOf(parts: readonly Said[]): string[] {
  const warm = parts.flatMap((p) => {
    const told = (stateOf(p.state, 'sensor')?.value as { temperature?: number } | undefined)?.temperature;
    return told === undefined || !isOfNow(p.reach) ? [] : [{ told, isHeating: p.kind === 'thermostat' }];
  });
  const rooms = warm.filter((w) => w.isHeating);
  const told = (rooms.length === 0 ? warm.slice(0, 1) : rooms).map((w) => w.told);
  if (told.length === 0) return [];
  const [low, high] = [Math.min(...told), Math.max(...told)];
  return [low === high ? `${degrees(low)} inside.` : `${degrees(low)} to ${degrees(high)} inside.`];
}
