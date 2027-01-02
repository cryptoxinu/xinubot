import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Clock } from '../ports.ts';

const MOST_UNVERIFIED = 64;
/** A connection that was told no is closed this long after, so that the answer arrives before the end does. */
const LINGER_MS = 1000;

/** The last request of a connection, and whose it is. */
interface Use {
  deviceId: string;
  req: IncomingMessage;
  res: ServerResponse;
}

/** The open connections. Of those that never carried a verified request at most 64 stay (rule 7). */
export class Connections {
  readonly #clock: Clock;
  readonly #all = new Set<Duplex>();
  /** In the order they came. */
  readonly #unverified = new Set<Duplex>();
  readonly #uses = new Map<Duplex, Use>();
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
      this.#uses.delete(socket);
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

  /** Without `use` it is nobody's yet, or a socket that ends in a way of its own. */
  verified(socket: Duplex, use?: Use): void {
    this.#unverified.delete(socket);
    if (use === undefined) this.#uses.delete(socket);
    else this.#uses.set(socket, use);
  }

  /**
   * Ends the connections of a device whose trust has ended: at once where a body or an answer is on its way, and the
   * others a moment later, so that it still hears what has become of it.
   */
  endOf(deviceId: string): void {
    for (const [socket, { deviceId: of, req, res }] of this.#uses) {
      if (of !== deviceId) continue;
      if (!req.complete || (res.headersSent && !res.writableFinished)) socket.destroy();
      else {
        const timer = this.#clock.setTimer(LINGER_MS, () => socket.destroy());
        socket.on('close', () => timer.cancel());
      }
    }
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
