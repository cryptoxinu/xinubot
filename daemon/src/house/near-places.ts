import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Tx } from '../store/index.ts';

// At which address a thing at home was reached last, for a connector of a bot (R-631, point 5). Whoever has the name of a
// thing gets its key, so another address waits for the owner's yes. Only a hash of an address is kept, and nothing of the
// home can be read in it. The addresses of a home are few, so whoever has the hash can try them all.

/** After a no the same address is not asked about for so long. */
const NO_MS = 24 * 60 * 60_000;

interface Row {
  /** Where something was really sent, or where the owner has said yes to. Null: nowhere yet. */
  is: string | null;
  /** The card that is open for another address. */
  ask: { to: string; card: string } | null;
  no: { to: string; at: number } | null;
}
type Stored = { [K in keyof Row]: Row[K] };
const KEY = 'house_near:';
const keyOf = (thing: string): `house_near:${string}` => `${KEY}${thing}`;
const rowOf = (r: Reader, thing: string): Row =>
  readMeta<Stored>(r, keyOf(thing), { is: null, ask: null, no: null });
const write = (t: Tx, thing: string, row: Stored, now: number): void => writeMeta(t, keyOf(thing), row, now);
const isOpen = (r: Reader, card: string): boolean =>
  r.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([card]) !== undefined;
const withdraw = (t: Tx, { ask }: Row): void => {
  if (ask !== null && isOpen(t, ask.card)) t.updateCard(ask.card, { state: 'superseded' });
};

export const placeOf = (address: string): string => sha256Hex(address);
export const lastPlace = (r: Reader, thing: string): string | null => rowOf(r, thing).is;

/** Whether the owner has to say yes before the key of the thing goes there. The first address needs none. */
export function needsYes(r: Reader, thing: string, place: string): boolean {
  const { is } = rowOf(r, thing);
  return is !== null && is !== place;
}
/** Puts the question on a card, unless one is open or the owner has said no to this address today. */
export function askOnce(
  t: Tx,
  { thing, place, now }: { thing: string; place: string; now: number },
  put: () => string | null,
): void {
  const row = rowOf(t, thing);
  if (row.no?.to === place && now - row.no.at < NO_MS) return;
  if (row.ask !== null && isOpen(t, row.ask.card)) {
    if (row.ask.to === place) return;
    // A yes counts for the address that was asked about, and the thing is not there any more.
    withdraw(t, row);
  }
  const card = put();
  if (card !== null) write(t, thing, { is: row.is, ask: { to: place, card }, no: null }, now);
}
/** Something was sent there and an answer came. Gives whether that is another address than before. */
export function noteSent(
  t: Tx,
  { thing, place, now }: { thing: string; place: string; now: number },
): boolean {
  const row = rowOf(t, thing);
  if (row.is === place && row.ask === null) return false;
  withdraw(t, row);
  write(t, thing, { is: place, ask: null, no: null }, now);
  return row.is !== null && row.is !== place;
}
/** The answer to a card of `askOnce`. Null: it is none. */
export function answered(t: Tx, card: string, isYes: boolean, now: number): { thing: string } | null {
  const found = t
    .prepare("SELECT key FROM meta WHERE key GLOB 'house_near:*' AND value ->> '$.ask.card' = ?")
    .get([card]);
  if (found === undefined) return null;
  const thing = String(found['key']).slice(KEY.length);
  const { is, ask } = rowOf(t, thing);
  if (ask === null) return null;
  const no = isYes ? null : { to: ask.to, at: now };
  write(t, thing, { is: isYes ? ask.to : is, ask: null, no }, now);
  return { thing };
}
/** Its connector is gone, and a question about it with it. */
export function forgetPlace(t: Tx, thing: string): void {
  withdraw(t, rowOf(t, thing));
  t.prepare('DELETE FROM meta WHERE key = ?').run([keyOf(thing)]);
}
