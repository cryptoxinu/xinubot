import type { HouseChanged, HouseState, Json, JsonObject } from '@xinu/proto';
import type { State } from '@xinu/proto/house';
import type { Tx } from '../store/index.ts';
import { type Ability, type Kind, type Value, isTold } from './model.ts';

/**
 * What a change of a value is. `turn`: on or off, open or closed, locked, somebody there, an alarm; it is an event.
 * `word`: another word of a thing, for the log. `number`: a reading or a position, which moves all the time: only the
 * present one is kept, and the log takes one now and then. `reading`: we only know more or less of it than before, so
 * the present one is kept, but nobody did anything.
 */
export type News = 'turn' | 'word' | 'number' | 'reading';

/** What is less than this is noise and is kept back for a while (R-471, point 6). */
const WATTS = { least: 2, most: 10, share: 0.05 } as const;
const STEPS: Readonly<Record<string, (was: number, by: number) => boolean>> = {
  temperature: (_, by) => by >= 2,
  humidity: (_, by) => by >= 2,
  light: (was, by) => by >= Math.max(10, was / 10),
};
const QUIET_MS = 10 * 60_000;
/** What a sensor says yes or no to. */
const TURNS = ['motion', 'contact', 'leak', 'smoke', 'gas'];
const WARNS = ['contact', 'leak', 'smoke', 'gas'];
const WATCHED: ReadonlySet<Kind> = new Set<Kind>(['lock', 'garage', 'gate', 'alarm', 'siren', 'valve']);

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const isSameValue = (a: Json, b: Json): boolean => canonical(a) === canonical(b);
const canonical = (v: Json): string =>
  isObject(v) ? JSON.stringify(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : JSON.stringify(v);

/** What a value that a device told is beside the last one. Null when it is the same, or the same with a little noise. */
export function newsOf(
  kind: Kind,
  ability: Ability,
  before: HouseState | undefined,
  next: Value,
  at: number,
): News | null {
  const was = before?.value;
  if (ability === 'media') {
    const [then, now] = [was === undefined ? undefined : filledIn(next, was), filledIn(was, next)];
    if (then !== undefined && isSameValue(then, now)) return 'reading';
    return playIn(then) === playIn(now) ? 'number' : 'word';
  }
  if (was !== undefined && isSameValue(was, next)) return null;
  if (ability === 'power' || ability === 'lock') return 'turn';
  if (ability === 'mode') return kind === 'alarm' ? 'turn' : 'word';
  if (ability === 'vacuum' || ability === 'camera') return 'word';
  const [a, b] = [isObject(was) ? was : {}, isObject(next) ? next : {}];
  if (ability === 'cover') return isShut(a) === isShut(b) ? 'number' : 'turn';
  if (ability === 'sensor' && TURNS.some((n) => a[n] !== b[n])) return 'turn';
  // That it is not known any more is no noise.
  if (next === null || was === undefined || before === undefined || at - before.at >= QUIET_MS)
    return 'number';
  if (ability === 'energy') {
    const by = Math.abs(Number(b['watts']) - Number(a['watts']));
    const { least, most, share } = WATTS;
    return by >= most || (by >= least && by >= Math.abs(Number(a['watts'])) * share) ? 'number' : null;
  }
  if (ability !== 'sensor') return 'number';
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  const isMoved = [...names].some((n) => {
    const [x, y, step] = [a[n], b[n], STEPS[n]];
    if (step === undefined || typeof x !== 'number' || typeof y !== 'number') return x !== y;
    return step(x, Math.abs(y - x));
  });
  return isMoved ? 'number' : null;
}
const playIn = (v: Value | undefined): Json | undefined => (isObject(v) ? v['play'] : undefined);
/** What a speaker plays or who plays along it cannot always say. Nobody has turned it then, so what it said last fills it. */
export function filledIn(was: Value | undefined, next: Value): Value {
  if (!isObject(next)) return next;
  const { muted, ...said } = next;
  const left = [
    ...(next['play'] === undefined ? ['play', 'title', 'by', 'radio'] : []),
    ...(next['with'] === undefined ? ['with'] : []),
  ];
  const kept = Object.entries(isObject(was) ? was : {}).filter(([k]) => left.includes(k));
  return { ...Object.fromEntries(kept), ...said, ...(muted === true ? { muted } : {}) };
}
/** What nobody may miss one change of, however often it comes: a way in, an alarm, and what warns of fire, gas or water. */
export function isNeverLeftOut(kind: Kind, ability: Ability, was: Value | undefined, next: Value): boolean {
  if (ability === 'lock' || WATCHED.has(kind)) return true;
  if (ability !== 'sensor') return false;
  const [a, b] = [isObject(was) ? was : {}, isObject(next) ? next : {}];
  return WARNS.some((n) => a[n] !== b[n]);
}
const isShut = (v: JsonObject): boolean | undefined =>
  typeof v['position'] === 'number' ? v['position'] === 0 : undefined;

export function writeState(t: Tx, part: string, s: HouseState): void {
  t.prepare(
    `INSERT INTO house_state (part_id, ability, value, at, source, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?4)
     ON CONFLICT (part_id, ability) DO UPDATE SET value = excluded.value, at = excluded.at, source = excluded.source`,
  ).run([part, s.ability, JSON.stringify(s.value), s.at, s.source]);
}
export function dropState(t: Tx, part: string, ability: Ability): void {
  t.prepare('DELETE FROM house_state WHERE part_id = ? AND ability = ?').run([part, ability]);
}
/** A value in no form of the model is dropped where it comes in; what a device said is never worth a fault. */
export const isUsable = (s: State): boolean => isTold(s.ability, s.value);

export interface LogRow {
  part: string;
  ability: Ability;
  from: Value | null;
  to: Value;
  cause: string;
  result: 'told' | 'sent';
  at: number;
  tTap?: number;
  tIn?: number;
  leftOut?: number;
  afterSilence?: boolean;
}
/**
 * The highest number that this process has given to a row. A late answer, an end that is kept and a card know their row by
 * its number alone, and the database would give that of a last row which was purged to the next one.
 */
let highest = 0;
export function writeLog(t: Tx, l: LogRow): number {
  const row = t
    .prepare(
      `INSERT INTO house_log
         (id, at, part_id, ability, value_from, value_to, cause, t_tap, t_in, result, left_out, created_at, after_silence)
       VALUES (max(?11, (SELECT COALESCE(max(id), 0) FROM house_log)) + 1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?1, ?12)
       RETURNING id`,
    )
    .get([
      ...[l.at, l.part, l.ability, l.from === null ? null : JSON.stringify(l.from), JSON.stringify(l.to)],
      ...[l.cause, l.tTap ?? null, l.tIn ?? null, l.result, l.leftOut ?? null, highest],
      l.afterSilence === true ? 1 : 0,
    ]);
  highest = Number(row?.['id']);
  return highest;
}

/** For what is stored. A reading is not: who looks at it gets it live. */
export const changed = (t: Tx, payload: HouseChanged): void => {
  t.append({ type: 'house.changed', payload });
};
export const changedPart = (t: Tx, ...parts: string[]): void => changed(t, { parts: parts });
