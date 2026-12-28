import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { writeMeta } from '../gateway/meta.ts';
import type { Tx } from '../store/index.ts';

// At which address a thing at home was reached last, for a connector of a bot (R-631, point 5). Whoever has the name of a
// thing gets its key, so another address waits for the owner's yes. Only a hash of an address is kept, and nothing of the
// home can be read in it. The addresses of a home are few, so whoever has the hash can try them all. Each home has its own:
// the same address in a second one is another device.

/** After a no the same address is not asked about for so long. */
const NO_MS = 24 * 60 * 60_000;
/**
 * So long after a question about a thing there is no other one about it, in whichever home. Its address may go to and fro,
 * and so may the server. That also bounds what is kept: a day has room for 25 refusals, and each of them is known for all
 * of its day.
 */
const ASK_MS = 60 * 60_000;
/** As many as the owner can call home, and some more. */
const MOST_HOMES = 8;

interface Row {
  /** Where its key was handed over, where it has answered without one, or where the owner said yes to. Null: nowhere yet. */
  is: string | null;
  /** The card that is open for another address. */
  ask: { to: string; card: string } | null;
  /** When the last card was put. */
  askedAt: number | null;
  no: { to: string; at: number }[];
  /** It has moved, and the owner has not heard of it yet. */
  isNews: boolean;
}
type StoredRow = { [K in keyof Row]: Row[K] };
/** By the hash of the network, the one that was used last at the end. */
type Homes = { [home: string]: StoredRow };
export interface Thing {
  thing: string;
  /** The network in which it was heard. */
  mark: string;
}
const KEY = 'house_near:';
const keyOf = (thing: string): `house_near:${string}` => `${KEY}${thing}`;
const NONE: Row = { is: null, ask: null, askedAt: null, no: [], isNews: false };
/** Of a row that nobody can read: no address is this one, so the next one waits for a yes. */
const SOMEWHERE = sha256Hex('');
const LOST: Row = { ...NONE, is: SOMEWHERE };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isNumber = (v: unknown): v is number => typeof v === 'number';
const isRow = (v: unknown): v is StoredRow =>
  isObject(v) &&
  (v['is'] === null || isText(v['is'])) &&
  (v['ask'] === null || (isObject(v['ask']) && isText(v['ask']['to']) && isText(v['ask']['card']))) &&
  (v['askedAt'] === null || isNumber(v['askedAt'])) &&
  Array.isArray(v['no']) &&
  v['no'].every((x: unknown) => isObject(x) && isText(x['to']) && isNumber(x['at'])) &&
  typeof v['isNews'] === 'boolean';
/**
 * `isLost`: something was kept that nobody can read. That stops nobody, and it stays known for as long as the connector is
 * there: in each home that has no row since then, nobody can say where the thing was.
 */
interface Read {
  homes: Homes;
  isLost: boolean;
}
function readIn(text: string): Read {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { homes: {}, isLost: true };
  }
  if (!isObject(v) || !isObject(v['homes'])) return { homes: {}, isLost: true };
  const all = Object.entries(v['homes']);
  return {
    homes: Object.fromEntries(all.map(([home, row]) => [home, isRow(row) ? row : LOST])),
    isLost: v['isLost'] === true,
  };
}
function allOf(r: Reader, thing: string): Read {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([keyOf(thing)]);
  return row === undefined ? { homes: {}, isLost: false } : readIn(String(row['value']));
}
const homeOf = (mark: string): string => sha256Hex(mark).slice(0, 16);
function rowOf(r: Reader, { thing, mark }: Thing): Row {
  const { homes, isLost } = allOf(r, thing);
  return homes[homeOf(mark)] ?? (isLost ? LOST : NONE);
}
function writeIn(t: Tx, thing: string, home: string, row: StoredRow, now: number): void {
  const { homes: all, isLost } = allOf(t, thing);
  const others = Object.entries(all).filter(([name]) => name !== home);
  const homes = Object.fromEntries([...others.slice(1 - MOST_HOMES), [home, row]]);
  writeMeta(t, keyOf(thing), { homes, ...(isLost ? { isLost } : {}) }, now);
}
const write = (t: Tx, { thing, mark }: Thing, row: StoredRow, now: number): void =>
  writeIn(t, thing, homeOf(mark), row, now);
const isOpen = (r: Reader, card: string): boolean =>
  r.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([card]) !== undefined;
const withdraw = (t: Tx, { ask }: Row): void => {
  if (ask !== null && isOpen(t, ask.card)) t.updateCard(ask.card, { state: 'superseded' });
};
const inForce = (no: Row['no'], now: number): Row['no'] => no.filter(({ at }) => now - at < NO_MS);

export const placeOf = (address: string): string => sha256Hex(address);
export const lastPlace = (r: Reader, of: Thing): string | null => rowOf(r, of).is;

/** Whether the owner has to say yes before the key of the thing goes there. The first address needs none. */
export function needsYes(r: Reader, of: Thing, place: string): boolean {
  const { is } = rowOf(r, of);
  return is !== null && is !== place;
}
/**
 * Puts the question on a card: one an hour for a thing in all homes together, and none for an address that the owner has
 * refused today. The one that is open stays until then: a yes to it counts for its own address alone.
 */
export function askOnce(
  t: Tx,
  { place, now, ...of }: Thing & { place: string; now: number },
  put: () => string | null,
): void {
  const row = rowOf(t, of);
  const no = inForce(row.no, now);
  if (no.some((x) => x.to === place)) return;
  if (row.ask?.to === place && isOpen(t, row.ask.card)) return;
  const asked = Object.values(allOf(t, of.thing).homes).flatMap((x) => x.askedAt ?? []);
  if (asked.some((at) => now - at < ASK_MS)) return;
  withdraw(t, row);
  const card = put();
  if (card !== null) write(t, of, { ...row, ask: { to: place, card }, askedAt: now, no }, now);
}
/**
 * The key goes there now, whether anybody answers or not: from here on every other address waits for a yes. Gives how to
 * take that back, for a request that was not sent after all.
 */
export function noteGoes(
  t: Tx,
  { place, now, ...of }: Thing & { place: string; now: number },
): (t: Tx) => void {
  const row = rowOf(t, of);
  if (row.is === place && row.ask === null) return () => undefined;
  withdraw(t, row);
  write(t, of, { ...row, is: place, ask: null }, now);
  if (row.is !== null) return () => undefined;
  return (x) => {
    const after = rowOf(x, of);
    if (after.is === place) write(x, of, { ...after, is: null }, now);
  };
}
/** Something without a key has answered there. */
export function noteSent(t: Tx, { place, now, ...of }: Thing & { place: string; now: number }): void {
  const row = rowOf(t, of);
  if (row.is === place) return;
  withdraw(t, row);
  write(
    t,
    of,
    { ...row, is: place, ask: null, isNews: row.isNews || (row.is !== null && row.is !== SOMEWHERE) },
    now,
  );
}
/** Says that a thing has moved. What could not be said stays news. */
export function sayMoved(t: Tx, { now, ...of }: Thing & { now: number }, say: () => boolean): void {
  const row = rowOf(t, of);
  if (row.isNews && say()) write(t, of, { ...row, isNews: false }, now);
}
/** The answer to a card of `askOnce`. Null: it is none. */
export function answered(t: Tx, card: string, isYes: boolean, now: number): { thing: string } | null {
  const found = t
    .prepare("SELECT key, value FROM meta WHERE key GLOB 'house_near:*'")
    .all([])
    .flatMap((m) =>
      Object.entries(readIn(String(m['value'])).homes).map(([home, row]) => ({
        ...{ thing: String(m['key']).slice(KEY.length), home, row },
      })),
    )
    .find(({ row }) => row.ask?.card === card);
  if (found === undefined) return null;
  const { thing, home, row } = found;
  const to = row.ask?.to ?? '';
  const others = inForce(row.no, now).filter((x) => x.to !== to);
  const no = isYes ? others : [...others, { to, at: now }];
  writeIn(t, thing, home, { ...row, is: isYes ? to : row.is, ask: null, no }, now);
  return { thing };
}
/** Its connector is gone, and every question about it with it. */
export function forgetPlace(t: Tx, thing: string): void {
  for (const row of Object.values(allOf(t, thing).homes)) withdraw(t, row);
  t.prepare('DELETE FROM meta WHERE key = ?').run([keyOf(thing)]);
}
