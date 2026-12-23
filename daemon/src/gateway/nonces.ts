import type { Clock } from '../ports.ts';

const KEEP_MS = 5 * 60_000;

/** The nonces of the last five minutes, in memory: a request from before the start is refused by its time. */
export class Nonces {
  readonly #clock: Clock;
  readonly #seen = new Map<string, number>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** False when this key used the nonce before. Called only after its signature was checked. */
  take(keyId: string, nonce: string): boolean {
    const now = this.#clock.now();
    // Insertion order is time order, so the old ones are in front.
    for (const [key, at] of this.#seen) {
      if (at > now - KEEP_MS) break;
      this.#seen.delete(key);
    }
    const key = `${keyId} ${nonce}`;
    if (this.#seen.has(key)) return false;
    this.#seen.set(key, now);
    return true;
  }
}

/** 16 bytes as base64url without padding. */
export function isNonce(text: string): boolean {
  return /^[A-Za-z0-9_-]{22}$/.test(text) && Buffer.from(text, 'base64url').toString('base64url') === text;
}
