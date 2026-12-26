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

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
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
  media: (v) =>
    v === 'playing' ||
    v === 'paused' ||
    (isObject(v) && Object.keys(v).length === 1 && whole(v['volume'], 0, 100)),
  vacuum: oneOf('cleaning', 'paused', 'docked'),
};

/** Whether an act may ask this of a part. */
export const isAct = (ability: Ability, value: Value, limits: Limits): boolean =>
  ACTS[ability]?.(value, limits) ?? false;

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
  media: (v) => isObject(v) && oneOf('playing', 'paused')(v['play']),
  vacuum: oneOf('docked', 'cleaning', 'paused', 'returning', 'stuck'),
  energy: (v) => isObject(v) && whole(v['watts'], -100_000, 1_000_000),
  camera: (v) => v === 'present',
};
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
  if (ability === 'colour' && isObject(asked) && isObject(told)) {
    const [a, b] = [Number(asked['hue']), Number(told['hue'])];
    return (
      Math.min(Math.abs(a - b), 360 - Math.abs(a - b)) <= 3 &&
      near(asked['saturation'], told['saturation'], 2)
    );
  }
  if (ability === 'cover' && isObject(told))
    return asked === 'stop' ? told['moving'] === false : near(asked, told['position'], 2);
  if (ability === 'media' && isObject(told))
    return isObject(asked) ? near(asked['volume'], told['volume'], 1) : told['play'] === asked;
  if (ability === 'vacuum') return asked === told || (asked === 'docked' && told === 'returning');
  return asked === told;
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
  if (ability === 'media')
    return isObject(asked) ? { play: 'paused', ...was, ...asked } : { ...was, play: asked };
  return asked;
}

/** What must be asked of a part to have it as it was told before, in this order. Nothing for what cannot be set back. */
export function asActs(ability: Ability, told: Value): Value[] {
  if (ability === 'cover' && isObject(told)) return only(told['position']);
  if (ability === 'media' && isObject(told))
    return [...(told['volume'] === undefined ? [] : [{ volume: told['volume'] }]), ...only(told['play'])];
  if (ability === 'vacuum')
    return [told === 'cleaning' ? 'cleaning' : told === 'paused' ? 'paused' : 'docked'];
  return ACTS[ability] === undefined || told === 'jammed' ? [] : [told];
}
const only = (v: Value | undefined): Value[] => (v === undefined || v === null ? [] : [v]);

export const stateOf = (states: readonly HouseState[], ability: Ability): HouseState | undefined =>
  states.find((s) => s.ability === ability);

/** What a thing says of itself, or said a moment ago: a sensor with a battery sleeps between two words. */
export const isOfNow = (reach: HousePart['reach']): boolean => reach === 'ok' || reach === 'sleeping';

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
