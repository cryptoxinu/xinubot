import type {
  HouseAbility,
  HouseKind,
  HouseLimits,
  HousePart,
  HouseState,
  Json,
  JsonObject,
} from '@xinu/proto';
import { withoutUnseen } from '../policy/odd-characters.ts';

export type Ability = HouseAbility;
export type Kind = HouseKind;
export type Limits = HouseLimits;
export type Value = Json;

/** The closed list of what a part can do or tell. What a device offers beside it is dropped (R-469). */
export const ABILITIES: readonly Ability[] = [
  ...(['power', 'level', 'colour', 'white', 'target', 'mode', 'lock', 'cover', 'sensor', 'media'] as const),
  ...(['vacuum', 'energy', 'camera'] as const),
];
/** All that is seen of a lamp. A colour and a white are never both there: it is in one of the two. */
export const LIGHT: readonly Ability[] = ['power', 'level', 'colour', 'white'];

/** What a thermostat may be put to without a signature, in tenths of a degree, until the owner says otherwise. */
export const TARGET_LIMITS = { min: 160, max: 250 } as const;

export const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const whole = (v: unknown, min: number, max: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const oneOf =
  (...words: string[]) =>
  (v: unknown): boolean =>
    typeof v === 'string' && words.includes(v);

const isColour = (v: unknown): boolean =>
  isObject(v) && Object.keys(v).length === 2 && whole(v['hue'], 0, 360) && whole(v['saturation'], 0, 100);

/** The values that an act may ask for. What is not here only tells. */
const ACTS: Partial<Record<Ability, (v: unknown, limits: Limits) => boolean>> = {
  power: oneOf('on', 'off'),
  level: (v) => whole(v, 0, 100),
  colour: isColour,
  white: (v) => whole(v, 1500, 9000),
  target: (v) => whole(v, 0, 1000),
  mode: (v, limits) => typeof v === 'string' && (limits.modes ?? []).includes(v),
  lock: oneOf('locked', 'unlocked'),
  cover: (v) => v === 'stop' || whole(v, 0, 100),
  media: isMediaAct,
  vacuum: oneOf('cleaning', 'paused', 'docked'),
};

/** What a speaker may be asked beside play, pause and a volume, by the word for it in its limits. */
type Plays = NonNullable<Limits['plays']>[number];
/** "A bit louder" is 1 and "much quieter" is -3. */
export const MOST_STEP = 3;
/** The volume above which nothing here sets a speaker, until the owner says otherwise: loud, and nobody is hurt by it. */
export const LOUDEST = 50;
export const loudestOf = ({ loudest }: Limits): number => loudest ?? LOUDEST;

function isMediaAct(v: unknown, { plays = [] }: Limits): boolean {
  const can = (x: Plays): boolean => plays.includes(x);
  if (v === 'playing' || v === 'paused') return true;
  if (v === 'next' || v === 'radio') return can(v);
  if (v === 'alone') return can('together');
  if (!isObject(v) || Object.keys(v).length !== 1) return false;
  if (v['favourite'] !== undefined) return can('favourite') && favouriteIn(v) !== undefined;
  if (v['with'] !== undefined) return can('together') && typeof v['with'] === 'string';
  if (v['step'] !== undefined)
    return can('step') && whole(v['step'], -MOST_STEP, MOST_STEP) && v['step'] !== 0;
  return whole(v['volume'], 0, 100);
}

/** The name by which something that the owner has saved is asked for. One line, as it stands on a card. */
export function favouriteIn(v: unknown): string | undefined {
  const name = isObject(v) ? v['favourite'] : undefined;
  return typeof name === 'string' && name !== '' && shownText(name) === name ? name : undefined;
}

/** Whether an act may ask this of a part. */
export const isAct = (ability: Ability, value: Value, limits: Limits): boolean =>
  ACTS[ability]?.(value, limits) ?? false;
/**
 * The next title, a step louder and what was saved by a name are done and over: nothing that is told ever says that it
 * stands so, and nobody can wait for it.
 */
export const isPassing = (ability: Ability, value: Value): boolean =>
  ability === 'media' &&
  (value === 'next' ||
    (isObject(value) && (value['step'] !== undefined || value['favourite'] !== undefined)));

/**
 * Whether the newer of two acts takes the place of the older one. Of a speaker only what undoes it does: a volume another
 * volume, and "pause" what was to play. A volume and a title beside it are both done, and two steps are two.
 */
export function isUndoneBy(ability: Ability, older: Value, newer: Value): boolean {
  const sort = mediaSort(older);
  return ability !== 'media' || (sort !== undefined && sort === mediaSort(newer));
}
function mediaSort(v: Value): 'plays' | 'volume' | 'group' | undefined {
  if (favouriteIn(v) !== undefined) return 'plays';
  if (isPassing('media', v)) return undefined;
  if (isObject(v)) return v['volume'] === undefined ? 'group' : 'volume';
  return v === 'alone' ? 'group' : 'plays';
}

const READINGS: Readonly<Record<string, (v: unknown) => boolean>> = {
  ...Object.fromEntries(
    ['motion', 'contact', 'leak', 'smoke', 'gas'].map((n) => [n, (v: unknown) => typeof v === 'boolean']),
  ),
  temperature: (v) => whole(v, -1000, 2000),
  humidity: (v) => whole(v, 0, 100),
  light: (v) => whole(v, 0, 1_000_000),
  battery: (v) => whole(v, 0, 100),
  press: oneOf('single', 'double', 'long'),
};

/** The values that a device may tell. A form that is not here is dropped where it comes in. */
const TOLD: Readonly<Record<Ability, (v: unknown) => boolean>> = {
  power: oneOf('on', 'off'),
  level: (v) => whole(v, 0, 100),
  colour: isColour,
  white: (v) => whole(v, 1000, 20_000),
  target: (v) => whole(v, -500, 1000),
  mode: (v) => typeof v === 'string' && v.length <= 40,
  lock: oneOf('locked', 'unlocked', 'jammed'),
  cover: (v) => isObject(v) && whole(v['position'], 0, 100) && typeof v['moving'] === 'boolean',
  sensor: (v) => isObject(v) && Object.entries(v).every(([n, x]) => READINGS[n]?.(x) ?? false),
  media: isMedia,
  vacuum: oneOf('docked', 'cleaning', 'paused', 'returning', 'stuck'),
  energy: (v) => isObject(v) && whole(v['watts'], -100_000, 1_000_000),
  camera: (v) => v === 'present',
};
/** What a speaker tells: a title and who it is by are text from outside, and `with` are the parts that play the same. */
function isMedia(v: unknown): boolean {
  if (!isObject(v)) return false;
  const { play, volume, title, by, radio, muted, with: others } = v;
  const isText = (x: unknown): boolean => x === undefined || (typeof x === 'string' && x.length <= SHOWN);
  const isYes = (x: unknown): boolean => x === undefined || typeof x === 'boolean';
  if (play === undefined) {
    const soundOnly = Object.keys(v).every((k) => k === 'volume' || k === 'muted');
    return soundOnly && whole(volume, 0, 100) && isYes(muted);
  }
  return (
    oneOf('playing', 'paused')(play) &&
    (volume === undefined || whole(volume, 0, 100)) &&
    isText(title) &&
    isText(by) &&
    isYes(radio) &&
    isYes(muted) &&
    (others === undefined || (Array.isArray(others) && others.every((x) => typeof x === 'string')))
  );
}
/** The ability whose word says whether a way into the house is shut. */
const WAYS: Partial<Record<Kind, Ability>> = { lock: 'lock', garage: 'cover', gate: 'cover' };
export const wayOf = (kind: Kind): Ability | undefined => WAYS[kind];
/** A null is the word of a thing that does not know how it is: what it said before counts no more (R-537). */
export const isTold = (ability: Ability, value: Value): boolean => value === null || TOLD[ability](value);

/** The first of these that a thing has is what it is asked about: whether it is on, open or at work. */
const LEADS: readonly Ability[] = ['lock', 'cover', 'power', 'media', 'vacuum'];
/** The ability without whose word nobody knows how a thing is, whatever else it tells. A sensor has none. */
export function leadOf({ kind, abilities }: Pick<HousePart, 'kind' | 'abilities'>): Ability | undefined {
  if (kind === 'lock') return 'lock';
  if (kind === 'alarm' && abilities.includes('mode')) return 'mode';
  return LEADS.find((a) => abilities.includes(a));
}
/** Whether a thing has no word on how it is: of its lead, or of anything where it has none (R-537, point 4). */
export function isWordless(p: Pick<HousePart, 'kind' | 'abilities' | 'state'>): boolean {
  const lead = leadOf(p);
  return lead === undefined ? p.state.length === 0 : stateOf(p.state, lead) === undefined;
}

const near = (a: unknown, b: unknown, by: number): boolean =>
  typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= by;

/** Whether what a device tells is what was asked of it. Its own steps are coarser than ours, so a step is no difference. */
export function isWhatWasAsked(ability: Ability, asked: Value, told: Value): boolean {
  if (ability === 'level') return near(asked, told, 1);
  if (ability === 'white') return near(asked, told, 60);
  // One that counts in whole degrees Fahrenheit is up to 0.3 degrees off.
  if (ability === 'target') return near(asked, told, 3);
  if (ability === 'colour' && isObject(asked) && isObject(told)) {
    const [a, b] = [Number(asked['hue']), Number(told['hue'])];
    return (
      Math.min(Math.abs(a - b), 360 - Math.abs(a - b)) <= 3 &&
      near(asked['saturation'], told['saturation'], 2)
    );
  }
  if (ability === 'cover' && isObject(told))
    return asked === 'stop' ? told['moving'] === false : near(asked, told['position'], 2);
  if (ability === 'media' && isObject(told)) return isMediaAsAsked(asked, told);
  if (ability === 'vacuum') return asked === told || (asked === 'docked' && told === 'returning');
  return asked === told;
}

/** Of "next" and of a step nothing that is told says that it was done: the speaker's own answer does. */
function isMediaAsAsked(asked: Value, told: JsonObject): boolean {
  const others = Array.isArray(told['with']) ? told['with'] : [];
  if (asked === 'next') return false;
  if (asked === 'radio') return told['play'] === 'playing' && told['radio'] === true;
  if (asked === 'alone') return Array.isArray(told['with']) && others.length === 0;
  if (!isObject(asked)) return told['play'] === asked;
  if (asked['favourite'] !== undefined) return false;
  if (asked['with'] !== undefined) return others.includes(asked['with']);
  if (asked['step'] !== undefined || (asked['volume'] !== 0 && told['muted'] === true)) return false;
  return near(asked['volume'], told['volume'], 1);
}

/** Whether a device says that it tried and did not get there. Every other word may still be on the way to it. */
export const isFailure = (ability: Ability, told: Value): boolean =>
  (ability === 'lock' && told === 'jammed') || (ability === 'vacuum' && told === 'stuck');

/** What the state says while an act is under way: the value asked for, in the form in which it is told. */
export function asTold(ability: Ability, asked: Value, before: Value | undefined): Value {
  const was = isObject(before) ? before : {};
  if (ability === 'cover')
    return asked === 'stop'
      ? { position: Number(was['position'] ?? 0), moving: false }
      : { position: asked, moving: false };
  if (ability === 'media') return mediaAsTold(asked, was);
  return asked;
}
function mediaAsTold(asked: Value, was: JsonObject): JsonObject {
  // What comes next nobody knows yet.
  if (asked === 'next' || (asked === 'radio' && was['radio'] !== true))
    return { ...without(was, ['title', 'by']), play: 'playing' };
  if (asked === 'radio') return { ...was, play: 'playing' };
  if (favouriteIn(asked) !== undefined) return { ...without(was, ['title', 'by', 'radio']), play: 'playing' };
  if (asked === 'alone') return { ...was, with: [] };
  if (!isObject(asked)) return { ...was, play: asked };
  if (typeof asked['with'] === 'string') return { ...was, with: [asked['with']] };
  // How far a step goes the speaker says: it alone knows where it begins.
  if (asked['step'] !== undefined) return was;
  return { ...was, ...asked };
}
const without = (v: JsonObject, names: readonly string[]): JsonObject =>
  Object.fromEntries(Object.entries(v).filter(([k]) => !names.includes(k)));

/** What must be asked of a part to have it as it was told before, in this order. Nothing for what cannot be set back. */
export function asActs(ability: Ability, told: Value): Value[] {
  if (ability === 'cover' && isObject(told)) return only(told['position']);
  if (ability === 'media' && isObject(told)) return mediaActs(told);
  if (ability === 'vacuum')
    return [told === 'cleaning' ? 'cleaning' : told === 'paused' ? 'paused' : 'docked'];
  return ACTS[ability] === undefined || told === 'jammed' ? [] : [told];
}
function mediaActs(told: JsonObject): Value[] {
  // Of those that play together one is enough to be with all of them.
  const [first] = Array.isArray(told['with']) ? told['with'] : [];
  const volume = told['volume'] === undefined ? [] : [{ volume: told['volume'] }];
  // A whole word of a speaker, as an older card keeps it, says who plays along only beside the rest.
  if (told['with'] !== undefined && told['play'] === undefined)
    return [first === undefined ? 'alone' : { with: first }, ...volume];
  // It gets its old volume while it is still, and never sounds louder first.
  const play = only(told['play']);
  return told['play'] === 'paused' ? [...play, ...volume] : [...volume, ...play];
}
/**
 * What of a speaker an act moves, as it is now. Null for what cannot be set back: the title before, or what was lined up.
 * `lowersTo`: an act that makes it sound brings it down to this first, so its volume is among it.
 */
export function mediaBefore(asked: Value, now: Value, lowersTo = 100): JsonObject | null {
  if (!isObject(now) || asked === 'next') return null;
  const isNew = asked === 'radio' || favouriteIn(asked) !== undefined;
  if (isNew && now['play'] === 'playing') return null;
  const isJoining = isObject(asked) && asked['with'] !== undefined;
  const isMoved = isJoining || asked === 'alone' ? 'with' : isObject(asked) && !isNew ? 'volume' : 'play';
  const isLowered = (isJoining || asked === 'playing' || isNew) && Number(now['volume']) > lowersTo;
  const names = [isMoved, ...(isLowered ? ['volume'] : [])];
  const was = Object.fromEntries(Object.entries(now).filter(([k]) => names.includes(k)));
  return was[isMoved] === undefined ? null : was;
}
const only = (v: Value | undefined): Value[] => (v === undefined || v === null ? [] : [v]);

export const stateOf = (states: readonly HouseState[], ability: Ability): HouseState | undefined =>
  states.find((s) => s.ability === ability);

/** What a thing says of itself, or said a moment ago: a sensor with a battery sleeps between two words. */
export const isOfNow = (reach: HousePart['reach']): boolean => reach === 'ok' || reach === 'sleeping';

/** What a sensor warns of that goes on until somebody ends it. */
export const DANGERS = ['smoke', 'gas', 'leak'] as const;
export type Danger = (typeof DANGERS)[number];
/** What of it a sensor finds now. */
export const dangersIn = (told: Value): Danger[] =>
  isObject(told) ? DANGERS.filter((d) => told[d] === true) : [];
/** What somebody goes to bed on: a way into the house, an alarm, and what warns of an open window, of smoke or of gas. */
export const isWatched = ({ kind, state }: Pick<HousePart, 'kind' | 'state'>): boolean =>
  wayOf(kind) !== undefined || kind === 'alarm' || contactOf(state) !== undefined || isFireAlarm(state);
function isFireAlarm(state: readonly HouseState[]): boolean {
  const told = stateOf(state, 'sensor')?.value;
  return isObject(told) && (told['smoke'] !== undefined || told['gas'] !== undefined);
}
/** What can be on, by what it can do. */
export const canBeOn = ({ abilities }: Pick<HousePart, 'abilities'>): boolean =>
  (['power', 'media', 'vacuum'] as const).some((a) => abilities.includes(a));
/** Whether the door or the window that a sensor sits on is closed. */
export function contactOf(state: readonly HouseState[]): boolean | undefined {
  const told = stateOf(state, 'sensor')?.value;
  return isObject(told) && typeof told['contact'] === 'boolean' ? told['contact'] : undefined;
}

/** Whether a part counts as on for the sentence above the rooms: it burns, plays or cleans, and has said so itself. */
export function isOn({ reach, state }: Pick<HousePart, 'reach' | 'state'>): boolean {
  if (!isOfNow(reach)) return false;
  const media = stateOf(state, 'media')?.value;
  return (
    stateOf(state, 'power')?.value === 'on' ||
    (isObject(media) && media['play'] === 'playing') ||
    stateOf(state, 'vacuum')?.value === 'cleaning'
  );
}

/** The icon goes by the kind, and for a plug by what the owner says it runs. */
export const iconOf = (kind: Kind, runs?: string): string => (runs === undefined ? kind : `runs:${runs}`);

/** The longest text of a device that is kept: a name, a maker, a model. */
export const SHOWN = 64;
/** Text from the network (rule 8): no character that nobody sees, one line, and an end. */
export function shownText(text: string): string {
  const plain = withoutUnseen(text)
    .replace(/\p{Cs}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cut(plain, SHOWN);
}
function cut(text: string, most: number): string {
  if (text.length <= most) return text;
  let out = '';
  for (const c of text) {
    if (out.length + c.length > most) break;
    out += c;
  }
  return out.trimEnd();
}
