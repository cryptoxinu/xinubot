import type { MacInside } from './ports.ts';

const GIB = 1024 ** 3;
const SHORT_AFTER_MS = 5 * 60_000;
/** macOS inside wrote so much to its own swap: it goes on, and it is slow. */
export const SWAP_MOST = 2 * GIB;
/** Under this more memory would not help. */
export const INSIDE_DISK_LEAST = 3_000_000_000;

/** Whether the guest is short of memory (R-586, point 16): its level is not normal for 5 minutes, or 2 GB of swap. */
export class InsideSigns {
  #last: MacInside | null = null;
  #notNormalSince: number | null = null;
  #isShort = false;

  get last(): MacInside | null {
    return this.#last;
  }
  get isShort(): boolean {
    return this.#isShort;
  }

  /** True when it has just become short. */
  saw(at: number, inside: MacInside): boolean {
    this.#last = inside;
    this.#notNormalSince = inside.level === 'normal' ? null : (this.#notNormalSince ?? at);
    const was = this.#isShort;
    this.#isShort =
      inside.swapBytes >= SWAP_MOST ||
      (this.#notNormalSince !== null && at - this.#notNormalSince >= SHORT_AFTER_MS);
    return this.#isShort && !was;
  }

  /** Another guest, or the same one anew. */
  forget(): void {
    this.#last = null;
    this.#notNormalSince = null;
    this.#isShort = false;
  }
}
