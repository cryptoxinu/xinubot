import type { Duplex } from 'node:stream';
import type { Clock } from '../ports.ts';

const MOST_UNVERIFIED = 64;
/** A connection that was told no is closed this long after, so that the answer arrives before the end does. */
const LINGER_MS = 1000;

/** The open connections. Of those that never carried a verified request at most 64 stay (rule 7). */
export class Connections {
  readonly #clock: Clock;
  readonly #all = new Set<Duplex>();
  /** In the order they came. */
  readonly #unverified = new Set<Duplex>();
  #trimming = false;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  add(socket: Duplex): void {
    this.#all.add(socket);
    this.#unverified.add(socket);
    socket.on('close', () => {
      this.#all.delete(socket);
      this.#unverified.delete(socket);
    });
    // One that breaks is closed right after; nobody else has to know.
    socket.on('error', () => undefined);
    if (this.#unverified.size <= MOST_UNVERIFIED || this.#trimming) return;
    // Two turns later, so that a request that came with its connection has been read and may have verified it.
    this.#trimming = true;
    this.#clock.setTimer(0, () => this.#clock.setTimer(0, () => this.#trim()));
  }

  #trim(): void {
    this.#trimming = false;
    for (const socket of this.#unverified) {
      if (this.#unverified.size <= MOST_UNVERIFIED) return;
      this.#unverified.delete(socket);
      socket.destroy();
    }
  }

  verified(socket: Duplex): void {
    this.#unverified.delete(socket);
  }

  /** Sends the last words of a connection and reads nothing more from it. */
  end(socket: Duplex, words: string): void {
    if (socket.destroyed) return;
    socket.pause();
    socket.end(words);
    const timer = this.#clock.setTimer(LINGER_MS, () => socket.destroy());
    socket.on('close', () => timer.cancel());
  }

  closeAll(): void {
    for (const socket of this.#all) socket.destroy();
  }
}
