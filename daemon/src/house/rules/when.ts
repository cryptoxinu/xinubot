import type { JsonObject } from '@xinu/proto';
import { type Ability, DANGERS, type Value, isWhatWasAsked } from '../model.ts';
import type { Cause } from '../acts.ts';
import { isSunUp } from './sun.ts';
import {
  type Cond,
  type HouseRule,
  type HouseWhen,
  MARGIN,
  type Place,
  type Press,
  type Sensed,
  type Stands,
  isYes,
} from './types.ts';

// What an event is to a rule, and whether its conditions hold. The runner and the look back into the log use the same.

/** What a part is now that it was not a moment ago. */
export interface News {
  part: string;
  ability: Ability;
  /** Undefined: it has never said a word of this before, so nothing has turned. */
  before: Value | undefined;
  value: Value;
  press?: Press;
  cause: Cause;
  at: number;
  /** Its row in the log, if it has one. */
  row: number | null;
  /** The first word after a silence that began then: it may have turned at any time since. */
  since?: number;
  /** The first reading arrived too late to date a change to the gap, but still breaks a continuous wait. */
  resumed?: true;
}
/** The house at one moment, for the conditions. */
export interface Moment {
  at: number;
  place: Place | null;
  /** Of the owner, for the hours of a rule in a house whose place nobody has said. */
  zone: string;
  valueOf(part: string, ability: Ability): Value | undefined;
  /** Null: no phone has said it yet. */
  isHome: boolean | null;
}

const isObject = (v: Value | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether a part is what a rule waits for. */
export function isSo({ ability, is }: Pick<Stands, 'ability' | 'is'>, value: Value | undefined): boolean {
  if (value === undefined || value === null) return false;
  if (ability === 'cover' && is === 'open')
    return isObject(value) && typeof value['position'] === 'number' && value['position'] > 0;
  return isWhatWasAsked(ability, is, value) || JSON.stringify(is) === JSON.stringify(value);
}

export const abilityOf = ({ what }: Pick<Sensed, 'what'>): Ability =>
  what === 'watts' ? 'energy' : 'sensor';
/** Null: it has not said. */
export function isSensed(s: Sensed, value: Value | undefined): boolean | null {
  const read = isObject(value) ? value[s.what] : undefined;
  if (isYes(s.what)) return typeof read === 'boolean' ? read === (s.value ?? true) : null;
  if (typeof read !== 'number') return null;
  const line = Number(s.value);
  return s.op === 'above' ? read > line : read < line;
}
/** Whether a value has gone back so far over the line that it can cross it again. */
function isBack(s: Sensed & { margin?: number }, value: Value): boolean {
  if (isYes(s.what)) return isSensed(s, value) === false;
  const read = isObject(value) ? value[s.what] : undefined;
  if (typeof read !== 'number') return false;
  const by = s.margin ?? MARGIN[s.what];
  return s.op === 'above' ? read <= Number(s.value) - by : read >= Number(s.value) + by;
}

/** Of a line that is crossed: it fires once, and then not before the value was back by the margin. */
export interface Armed {
  armed: boolean;
}
export function crossed(
  s: Sensed & { margin?: number },
  value: Value,
  was: Armed | undefined,
): Armed & { fires: boolean } {
  const is = isSensed(s, value);
  if (is === null) return { armed: was?.armed ?? false, fires: false };
  // The first word it says fires nothing: nobody saw it cross.
  if (was === undefined) return { armed: !is, fires: false };
  if (is) return { armed: false, fires: was.armed };
  return { armed: was.armed || isBack(s, value), fires: false };
}

/** Whether this event starts a rule, for all triggers but the line that is crossed and those that no part tells. */
export function isStartedBy(when: HouseWhen, n: News): boolean {
  if ('button' in when) return when.button === n.part && n.press === when.press;
  // A press says nothing of the rest of the sensor.
  if (n.press !== undefined || n.before === undefined || n.before === null) return false;
  if ('state' in when)
    return (
      when.state === n.part && when.ability === n.ability && isSo(when, n.value) && !isSo(when, n.before)
    );
  if ('sensor' in when && isYes(when.what))
    return (
      when.sensor === n.part &&
      abilityOf(when) === n.ability &&
      isSensed(when, n.value) === true &&
      isSensed(when, n.before) === false
    );
  return false;
}
/** Smoke, gas or water: it is still there when it is heard of late. */
export const isDanger = (when: HouseWhen): boolean =>
  'sensor' in when && DANGERS.some((d) => d === when.what) && (when.value ?? true) === true;
/**
 * Of a rule for what goes on, a danger or "for ten minutes": whether it is so. Null: the thing has not said. Undefined: this
 * rule waits for what happens in one moment, and that is past when it is heard of late.
 */
export function standsNow(when: HouseWhen, value: Value | undefined): boolean | null | undefined {
  if ('state' in when && when.for !== undefined) return value == null ? null : isSo(when, value);
  return 'sensor' in when && isDanger(when) ? isSensed(when, value) : undefined;
}
/** The part whose word starts it. */
export const watchedBy = (when: HouseWhen): { part: string; ability: Ability } | null => {
  if ('state' in when) return { part: when.state, ability: when.ability };
  if ('sensor' in when) return { part: when.sensor, ability: abilityOf(when) };
  return 'button' in when ? { part: when.button, ability: 'sensor' } : null;
};

const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** Of 22:00 to 06:00 the end is on the next day. The last minute is not in it. */
export function isBetween([from, to]: readonly [string, string], at: number, zone: string): boolean {
  const { hour, minute } = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  const [now, a, b] = [hour * 60 + minute, minutesOf(from), minutesOf(to)];
  return a < b ? now >= a && now < b : now >= a || now < b;
}

/** It asks who is home, to start or as a condition. */
export const goesByPresence = ({ when, onlyIf = [] }: Pick<HouseRule, 'when' | 'onlyIf'>): boolean =>
  (when !== null && 'presence' in when) || onlyIf.some((c) => 'home' in c);

/** What nobody knows does not hold: nothing fires blind (R-482, point 6). */
export function holds(c: Cond, m: Moment): boolean {
  if ('between' in c) return isBetween(c.between, m.at, m.place?.tz ?? m.zone);
  if ('sun' in c) return m.place !== null && isSunUp(m.at, m.place) === (c.sun === 'up');
  if ('home' in c) return m.isHome !== null && m.isHome === (c.home === 'somebody');
  if ('sensor' in c) return isSensed(c, m.valueOf(c.sensor, abilityOf(c))) === true;
  return isSo(c, m.valueOf(c.state, c.ability));
}
