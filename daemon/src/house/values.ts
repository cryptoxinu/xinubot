import type { HouseChanged, HouseState, Json, JsonObject } from '@xinu/proto';
import type { State } from '@xinu/proto/house';
import type { Tx } from '../store/index.ts';
import { type Ability, type Value, isTold } from './model.ts';

/** A meter and a temperature move all the time. What is less than this is kept back for a while (R-471, point 6). */
const WATTS = 10;
const SHARE = 0.05;
const TENTHS = 2;
const QUIET_MS = 10 * 60_000;

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const equal = (a: Json, b: Json): boolean => canonical(a) === canonical(b);
const canonical = (v: Json): string =>
  isObject(v) ? JSON.stringify(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : JSON.stringify(v);

/** Whether a value that a device told is another one, or only the same with a little noise. */
export function isNews(ability: Ability, before: HouseState | undefined, next: Value, at: number): boolean {
  if (before === undefined) return true;
  if (equal(before.value, next)) return false;
  if (at - before.at >= QUIET_MS) return true;
  if (ability === 'energy' && isObject(before.value) && isObject(next)) {
    const [was, is] = [Number(before.value['watts']), Number(next['watts'])];
    const by = Math.abs(is - was);
    return by >= WATTS || by >= Math.abs(was) * SHARE;
  }
  if (ability === 'sensor' && isObject(before.value) && isObject(next)) {
    const names = new Set([...Object.keys(before.value), ...Object.keys(next)]);
    return [...names].some((n) => {
      const [was, is] = [(before.value as JsonObject)[n], next[n]];
      if (n !== 'temperature' || typeof was !== 'number' || typeof is !== 'number') return was !== is;
      return Math.abs(is - was) >= TENTHS;
    });
  }
  return true;
}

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
}
export function writeLog(t: Tx, l: LogRow): number {
  const row = t
    .prepare(
      `INSERT INTO house_log (at, part_id, ability, value_from, value_to, cause, t_tap, t_in, result, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?1) RETURNING id`,
    )
    .get([
      ...[l.at, l.part, l.ability, l.from === null ? null : JSON.stringify(l.from), JSON.stringify(l.to)],
      ...[l.cause, l.tTap ?? null, l.tIn ?? null, l.result],
    ]);
  return Number(row?.['id']);
}

export const changed = (t: Tx, payload: HouseChanged): void => {
  t.append({ type: 'house.changed', payload });
};
export const changedPart = (t: Tx, ...parts: string[]): void => changed(t, { parts: parts });
