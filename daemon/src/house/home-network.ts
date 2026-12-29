import type { HouseNetwork } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { hostState, setHostState } from '../host/state.ts';
import type { Tx } from '../store/index.ts';
import type { Mark, Seen } from './ports.ts';
import { readHouse } from './rows.ts';

// Which networks are the owner's home, and what they are asked about any other (R-464). Only their signature adds one.

/**
 * So many networks are called home, and the one that they said it of first goes. With a second router, a second access point
 * and a new one every few years nobody is asked twice about one place.
 */
const MOST_MARKS = 8;
/** The places of which they have said that they are not their home. */
const MOST_NO = 32;
/** So long the server is on another network before the chat asks. In Rooms the question stands at once. */
export const ASKS_MS = 24 * 60 * 60_000;

/**
 * What is known of networks beside the homes that last. All of it is about how this Mac is connected, so it stands with the
 * state of the host, which no backup holds.
 */
export interface NetworkNotes {
  /** A home for as long as this connection lasts: nothing tells its network from another one (R-628, point 9). */
  passing?: string;
  /** There was one of these, so the next network is no first one. */
  hadPassing?: true;
  /** What is not their home, the last one first. */
  no?: string[];
  /** The network that is no home, and since when the server is on it. `isTold`: the chat has asked about it. */
  on?: { mark: string; since: number; isTold?: true };
}

const notesOf = (r: Reader): NetworkNotes => hostState(r, 'networks') ?? {};
const lastingOf = (r: Reader): string[] => readHouse(r)?.marks ?? [];

export function marksOf(r: Reader): string[] {
  const { passing } = notesOf(r);
  return [...lastingOf(r), ...(passing === undefined ? [] : [passing])];
}
/** They have said once where their home is, also when the server is not there or cannot tell it any more. */
export const hasHome = (r: Reader): boolean => lastingOf(r).length > 0 || notesOf(r).hadPassing === true;

function put(t: Tx, notes: NetworkNotes, now: number): void {
  if (JSON.stringify(notes) !== JSON.stringify(notesOf(t))) setHostState(t, 'networks', notes, now);
}

/** The owner has signed it. */
export function callHome(t: Tx, mark: string, isPassing: boolean, now: number): void {
  const { hadPassing, no = [] } = notesOf(t);
  const others = no.filter((m) => m !== mark);
  const kept: NetworkNotes = others.length === 0 ? {} : { no: others };
  if (isPassing) return put(t, { ...kept, passing: mark, hadPassing: true }, now);
  const marks = [mark, ...lastingOf(t).filter((m) => m !== mark)].slice(0, MOST_MARKS);
  t.prepare(
    `INSERT INTO house (id, name, marks, created_at) VALUES (1, 'Home', ?1, ?2)
     ON CONFLICT (id) DO UPDATE SET marks = excluded.marks`,
  ).run([JSON.stringify(marks), now]);
  put(t, { ...kept, ...(hadPassing === undefined ? {} : { hadPassing }) }, now);
}

export function saidNo(t: Tx, mark: string, now: number): void {
  const notes = notesOf(t);
  put(t, { ...notes, no: [mark, ...(notes.no ?? []).filter((m) => m !== mark)].slice(0, MOST_NO) }, now);
}

/** Nothing of the house is left, so nobody was ever asked. */
export const forgetNetworks = (t: Tx, now: number): void => setHostState(t, 'networks', null, now);

/** Called with each network that the server gets into, and with the one that it begins in. */
export function standsIn(t: Tx, seen: Seen, now: number): void {
  // Nobody can say yet which one it is, so nothing is over.
  if (seen === 'unknown') return;
  const { passing, on, ...rest } = notesOf(t);
  const stays = passing !== undefined && passing === seen?.mark ? { passing } : {};
  const isHome = seen !== null && (stays.passing !== undefined || lastingOf(t).includes(seen.mark));
  // While there is no connection at all the days on the other network go on.
  const away = seen === null || seen.mark === on?.mark ? on : { mark: seen.mark, since: now };
  put(t, { ...rest, ...stays, ...(isHome || away === undefined ? {} : { on: away }) }, now);
}

/** What the app asks about the network. Null: it is home, or there is none. */
export function networkOf(r: Reader, seen: Seen): HouseNetwork | null {
  if (seen === null || seen === 'unknown') return null;
  const { mark, link } = seen;
  if (marksOf(r).includes(mark)) return null;
  const { no = [], on } = notesOf(r);
  return {
    ...{ mark, link },
    // The connection may be older than the day on which it was first asked for, and it can break and come back.
    since: on?.mark === mark ? Math.min(on.since, seen.since) : seen.since,
    asks: no.includes(mark) ? 'no' : hasHome(r) ? 'changed' : 'first',
    ...(seen.passing === true ? { passing: true } : {}),
  };
}

/** When the chat asks about the network that the server is on, and since when it is there. Null: not at all. */
export function asksAt(r: Reader, seen: Seen): { at: number; since: number } | null {
  const network = networkOf(r, seen);
  const { on } = notesOf(r);
  if (network?.asks !== 'changed' || on === undefined || on.isTold === true) return null;
  return { at: on.since + ASKS_MS, since: network.since };
}
export function hasAsked(t: Tx, now: number): void {
  const { on, ...rest } = notesOf(t);
  if (on !== undefined) put(t, { ...rest, on: { ...on, isTold: true } }, now);
}

/** Whether the server still stands in the network that the owner has read of. */
export const isIn = (seen: Seen, mark: string, isPassing: boolean): seen is Mark =>
  seen !== null && seen !== 'unknown' && seen.mark === mark && (seen.passing === true) === isPassing;
