import { randomBytes } from 'node:crypto';
import type { Snapshot } from '@xinu/proto';
import type { Clock } from '../ports.ts';

/** A cut that nobody asks for any more is let go after this long. */
const KEEP_MS = 2 * 60_000;

/** The bots are the one list that a cut holds in memory, so they have a size: this much as JSON. */
export const MAX_BOTS_BYTES = 256 * 1024;

/** The first bots of the list that fit. */
export function fittingBots(bots: Snapshot['bots']): Snapshot['bots'] {
  let size = 1;
  const end = bots.findIndex((b) => (size += Buffer.byteLength(JSON.stringify(b)) + 1) > MAX_BOTS_BYTES);
  return end === -1 ? bots : bots.slice(0, end);
}

/** In the order in which a client gets them: first what was purged, last what is largest. */
export const LISTS = ['missed', 'threads', 'bots', 'cards', 'runs', 'state', 'messages'] as const;
type ListName = (typeof LISTS)[number];

/**
 * Where the next part begins: in which list, after which number, and how many entries under the next number are done
 * already. It travels in `next`, so a part can be asked for again.
 */
export interface Place {
  list: number;
  after: number;
  skip: number;
}
export const START: Place = { list: 0, after: 0, skip: 0 };

/** One entry on its way into a part, and the place behind it. */
export type Entry = { [K in ListName]: { list: K; entry: Snapshot[K][number]; next: Place } }[ListName];

/**
 * What a device is fetching. It holds the numbers of one moment and no content: rows that are newer than it are left
 * out, and the content of the others is read when its part is asked for.
 */
export interface Cut {
  /** What every part repeats. */
  numbers: Omit<Snapshot, ListName | 'next'>;
  bots: Snapshot['bots'];
  /** The ledger line that the client has. */
  ledger: number;
  /** The newest row of each table at that moment. */
  newest: { threads: number; cards: number; runs: number; messages: number };
}

/** As many entries as fit into `maxBytes`, at least one, and the place behind them; null when there are no more. */
export function partOf(entries: Iterable<Entry>, maxBytes: number): Omit<Snapshot, keyof Cut['numbers']> {
  const lists = { missed: [], threads: [], bots: [], cards: [], runs: [], state: [], messages: [] };
  let size = 0;
  let next = START;
  for (const e of entries) {
    const bytes = Buffer.byteLength(JSON.stringify(e.entry)) + 1;
    if (size > 0 && size + bytes > maxBytes) return { ...lists, next: nameOf(next) };
    (lists[e.list] as unknown[]).push(e.entry);
    size += bytes;
    next = e.next;
  }
  return { ...lists, next: null };
}

const nameOf = (p: Place): string => `${p.list}.${p.after}.${p.skip}`;
function placeOf(name: string): Place | null {
  const [, list, after, skip] = /^(\d)\.(\d{1,16})\.(\d{1,4})$/.exec(name) ?? [];
  return list === undefined ? null : { list: Number(list), after: Number(after), skip: Number(skip) };
}

interface Kept {
  id: string;
  cut: Cut;
  timer: { cancel(): void };
}

/** The snapshots whose later parts are still to be fetched, in memory alone and one for each device. */
export class Cuts {
  readonly #clock: Clock;
  readonly #cuts = new Map<string, Kept>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Keeps the cut and gives what its places are named with. */
  begin(deviceId: string, cut: Cut): string {
    this.drop(deviceId);
    const id = randomBytes(16).toString('base64url');
    this.#cuts.set(deviceId, { id, cut, timer: this.#watch(deviceId) });
    return id;
  }

  /** The cut that `next` belongs to and the place it names; null when the cut is gone. */
  find(deviceId: string, token: string): { id: string; cut: Cut; from: Place } | null {
    const dot = token.indexOf('.');
    const kept = this.#cuts.get(deviceId);
    const from = placeOf(token.slice(dot + 1));
    if (kept === undefined || kept.id !== token.slice(0, dot) || from === null) return null;
    kept.timer.cancel();
    kept.timer = this.#watch(deviceId);
    return { id: kept.id, cut: kept.cut, from };
  }

  #watch(deviceId: string): { cancel(): void } {
    return this.#clock.setTimer(KEEP_MS, () => this.drop(deviceId));
  }

  drop(deviceId: string): void {
    this.#cuts.get(deviceId)?.timer.cancel();
    this.#cuts.delete(deviceId);
  }

  clear(): void {
    for (const deviceId of [...this.#cuts.keys()]) this.drop(deviceId);
  }
}
