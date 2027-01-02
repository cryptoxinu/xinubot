import { type Abort, Semaphore, type WorkSlot } from '@matter/general';
import { type NetworkProfile, NetworkProfiles, type Peer } from '@matter/protocol';
import type { Clock } from '../../../ports.ts';

/** So many devices begin a conversation at one time. */
export const AT_ONCE = 4;
/**
 * One that has not answered by then goes on trying beside the others, and the next one has its turn. A device that is there
 * needs less, over Thread too, and each that is not there keeps the others waiting for as long.
 */
export const TURN_MS = 3_000;

interface Waiting {
  id: string;
  go: (slot: WorkSlot) => void;
}
/** Who comes first: the lowest number. Null: one that is only being added, which has somebody waiting for it. */
type Rank = (id: string) => number | null;

/**
 * After a start every device needs a whole handshake, as nothing of an earlier conversation is kept (CHANGES 1216). They
 * come a few at a time. One that somebody waits for begins at once.
 */
export class Turns {
  readonly #clock: Clock;
  readonly #rank: Rank;
  readonly #waiting = new Set<Waiting>();
  readonly #hurried = new Map<string, number>();
  #running = 0;
  /** Until all are known nobody can say who comes first. */
  #isOpen = false;

  constructor(clock: Clock, rank: Rank) {
    this.#clock = clock;
    this.#rank = rank;
  }

  open(): void {
    this.#isOpen = true;
    this.#next();
  }

  /** As long as this work is under way, the device waits for no other. */
  async hurry<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.#hurried.set(id, (this.#hurried.get(id) ?? 0) + 1);
    this.#next();
    try {
      return await work();
    } finally {
      const left = (this.#hurried.get(id) ?? 1) - 1;
      if (left === 0) this.#hurried.delete(id);
      else this.#hurried.set(id, left);
    }
  }

  take(id: string, abort?: AbortSignal): Promise<WorkSlot> {
    return new Promise((resolve, reject) => {
      abort?.throwIfAborted();
      const ended = (): void => {
        this.#waiting.delete(one);
        reject(abort?.reason as Error);
      };
      const one: Waiting = {
        id,
        go(slot) {
          abort?.removeEventListener('abort', ended);
          resolve(slot);
        },
      };
      abort?.addEventListener('abort', ended, { once: true });
      this.#waiting.add(one);
      this.#next();
    });
  }

  #next(): void {
    for (const w of [...this.#waiting])
      if (this.#hurried.has(w.id) || (this.#isOpen && this.#rank(w.id) === null)) this.#give(w);
    if (!this.#isOpen) return;
    while (this.#running < AT_ONCE && this.#waiting.size > 0) {
      // Of two with the same number the one that came first.
      const all = [...this.#waiting].map((w) => ({ w, rank: this.#rank(w.id) ?? 0 }));
      this.#give(all.reduce((a, b) => (b.rank < a.rank ? b : a)).w);
    }
  }

  #give(w: Waiting): void {
    this.#waiting.delete(w);
    this.#running += 1;
    let isOver = false;
    const close = (): void => {
      if (isOver) return;
      isOver = true;
      timer.cancel();
      this.#running -= 1;
      this.#next();
    };
    const timer = this.#clock.setTimer(TURN_MS, close);
    w.go({ close, [Symbol.dispose]: close });
  }
}

/** The way of one device to its turn, in the form in which matter.js asks for it. */
class TurnOf extends Semaphore {
  readonly #take: (abort?: AbortSignal) => Promise<WorkSlot>;
  constructor(id: string, take: (abort?: AbortSignal) => Promise<WorkSlot>) {
    super(id);
    this.#take = take;
  }
  override obtainSlot(abort?: Abort.Signal): Promise<WorkSlot> {
    return this.#take(abort === undefined || !('signal' in abort) ? abort : abort.signal);
  }
}

/**
 * How matter.js spares each kind of network, with one change: whoever begins a conversation asks `turns` first. Its own
 * limit counts for each kind by itself, knows no order, and there is none for Wi-Fi.
 */
export class HouseProfiles extends NetworkProfiles {
  readonly #turns: Turns;
  readonly #idOf: (peer: Peer) => string;
  /** This is asked for each message. */
  readonly #made = new WeakMap<Peer, { of: NetworkProfile; profile: NetworkProfile }>();

  constructor(turns: Turns, idOf: (peer: Peer) => string) {
    super();
    this.#turns = turns;
    this.#idOf = idOf;
  }

  override forPeer(peer: Peer): NetworkProfile {
    const of = super.forPeer(peer);
    const before = this.#made.get(peer);
    if (before?.of === of) return before.profile;
    const { id, additionalMrpDelay, mrpMargins } = of.connect ?? of;
    const semaphore = new TurnOf(id, (abort) => this.#turns.take(this.#idOf(peer), abort));
    const profile = { ...of, connect: { id, additionalMrpDelay, mrpMargins, semaphore } };
    this.#made.set(peer, { of, profile });
    return profile;
  }
}
