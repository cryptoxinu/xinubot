import { randomBytes } from 'node:crypto';
import type { Snapshot } from '@xinu/proto';
import type { Clock } from '../ports.ts';

/** A cut that nobody asks for any more is let go after this long. */
const KEEP_MS = 2 * 60_000;
/** How many devices may be fetching one at a time. The oldest gives way. */
const MOST = 4;

/** In the order in which a client gets them: first what was purged, last what is largest. */
const LISTS = ['missed', 'threads', 'bots', 'cards', 'state', 'messages'] as const;

/** The parts of a snapshot, each of about `maxBytes` or one entry. All carry the same numbers and an empty `next`. */
export function split(s: Snapshot, maxBytes: number): Snapshot[] {
  const empty = (): Snapshot => ({
    ...s,
    ...{ missed: [], threads: [], bots: [], cards: [], state: [], messages: [], next: null },
  });
  let part = empty();
  let size = 0;
  const parts = [part];
  for (const name of LISTS) {
    for (const entry of s[name]) {
      const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (size > 0 && size + bytes > maxBytes) {
        part = empty();
        parts.push(part);
        size = 0;
      }
      (part[name] as unknown[]).push(entry);
      size += bytes;
    }
  }
  return parts;
}

interface Cut {
  id: string;
  parts: Snapshot[];
  timer: { cancel(): void };
}

/** The snapshots whose later parts are still to be fetched, in memory alone and one for each device. */
export class Cuts {
  readonly #clock: Clock;
  readonly #cuts = new Map<string, Cut>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Keeps the parts and gives the first. */
  begin(deviceId: string, parts: Snapshot[]): Snapshot {
    this.#drop(deviceId);
    const [first] = parts;
    if (first === undefined) throw new TypeError('a snapshot has at least one part');
    if (parts.length === 1) return first;
    const [oldest] = this.#cuts.keys();
    if (this.#cuts.size >= MOST && oldest !== undefined) this.#drop(oldest);
    const id = randomBytes(16).toString('base64url');
    const linked = parts.map((p, i) => ({ ...p, next: i + 1 < parts.length ? `${id}.${i + 1}` : null }));
    this.#cuts.set(deviceId, { id, parts: linked, timer: this.#watch(deviceId) });
    return linked[0] ?? first;
  }

  /** The part that `next` named, as often as it is asked for; null when its cut is gone. */
  part(deviceId: string, token: string): Snapshot | null {
    const [id, n] = token.split('.');
    const cut = this.#cuts.get(deviceId);
    const part = cut?.id === id ? cut?.parts[Number(n)] : undefined;
    if (cut === undefined || part === undefined) return null;
    cut.timer.cancel();
    cut.timer = this.#watch(deviceId);
    return part;
  }

  #watch(deviceId: string): { cancel(): void } {
    return this.#clock.setTimer(KEEP_MS, () => this.#drop(deviceId));
  }

  #drop(deviceId: string): void {
    this.#cuts.get(deviceId)?.timer.cancel();
    this.#cuts.delete(deviceId);
  }

  clear(): void {
    for (const deviceId of [...this.#cuts.keys()]) this.#drop(deviceId);
  }
}
