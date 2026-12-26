import type { HostMemory, MemoryLevel } from './types.ts';

const MB = 1024 ** 2;
const GB = 1024 * MB;
const MINUTE = 60_000;
/** How far back the growth of the swap counts, and how long nothing may be wrong before work goes on. */
const WINDOW_MS = 10 * MINUTE;
const TIGHT = { free: 7 * GB, swapped: 200 * MB };
const SHORT = { free: 5 * GB, swapped: GB };

interface Look {
  at: number;
  out: number;
}

/**
 * Reads the memory of a host that others use too. The sign of the system itself comes too late to be the only one: it said
 * "normal" while 8 GB were pressed out of everybody. So free memory with the file cache counts, once it has been low for a
 * minute, and what was written to swap.
 */
export class MemorySigns {
  #looks: Look[] = [];
  /** Since when free memory is under each mark; null while it is not. */
  #under: { tight: number | null; short: number | null } = { tight: null, short: null };
  #level: MemoryLevel = 'calm';
  #lastSign = -Infinity;
  #severeSince: number | null = null;
  #severeMs = 0;

  get severeMs(): number {
    return this.#severeMs;
  }

  interrupted(): void {
    this.#severeSince = null;
    this.#severeMs = 0;
    this.#under = { tight: null, short: null };
  }

  /** For how long nothing has been wrong. */
  quietMs(at: number): number {
    return at - this.#lastSign;
  }

  level(at: number, m: HostMemory): MemoryLevel {
    const previous = this.#looks.at(-1)?.out;
    this.#looks = [...this.#looks.filter((l) => at - l.at <= WINDOW_MS), { at, out: m.swappedOutBytes }];
    const swapped = m.swappedOutBytes - Math.min(...this.#looks.map((l) => l.out));
    this.#under = {
      tight: m.freeBytes < TIGHT.free ? (this.#under.tight ?? at) : null,
      short: m.freeBytes < SHORT.free ? (this.#under.short ?? at) : null,
    };
    const forAMinute = (since: number | null): boolean => since !== null && at - since >= MINUTE;
    const now: MemoryLevel =
      m.pressure !== 1 || forAMinute(this.#under.short) || swapped >= SHORT.swapped
        ? 'short'
        : forAMinute(this.#under.tight) || swapped >= TIGHT.swapped
          ? 'tight'
          : 'calm';
    // A past burst stays in the ten-minute window even after swapping stops.
    const swapping = swapped >= SHORT.swapped && previous !== undefined && m.swappedOutBytes > previous;
    const severe = m.pressure !== 1 || forAMinute(this.#under.short) || swapping;
    this.#severeSince = severe ? (this.#severeSince ?? at) : null;
    this.#severeMs = at - (this.#severeSince ?? at);
    if (now === 'calm') {
      if (at - this.#lastSign >= WINDOW_MS) this.#level = 'calm';
      return this.#level;
    }
    this.#lastSign = at;
    // It goes up at once and down only over calm.
    if (this.#level !== 'short') this.#level = now;
    return this.#level;
  }
}
