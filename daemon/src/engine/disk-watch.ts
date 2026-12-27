import type { HostSample } from './types.ts';

const HOUR = 3_600_000;
const HALF = 12 * HOUR;
const DAY = 24 * HOUR;
const GB = 1000 ** 3;
/** Of the whole disk. On a very large one this much is enough. */
const SHARE = 0.1;
const MOST = 200 * GB;
/** Twice of what stops files and web pages. */
const LEAST = 10 * 1024 ** 3;
/** Once said, it stands until there is clearly more. */
const CLEARLY = 1.2;
/** So long before it would be full, and so long until it is over. */
const DAYS = 5;
const DAYS_OVER = 7;

/**
 * Whether the disk that all of this Mac shares fills up, days before anything stops: by what is left of it, and by how
 * fast it went over the last day. What another program writes counts too, since nobody else says it.
 */
export class DiskWatch {
  /** One reading an hour, the oldest first, and no more than a day needs. */
  #read: { at: number; free: number }[] = [];
  #isScarce = false;
  #isFast = false;
  #isOwnScarce = false;
  #says: string | null = null;

  /** Null while there is nothing to say. */
  get says(): string | null {
    return this.#says;
  }

  /** `at`: of a clock that nobody sets. */
  saw({ freeDiskBytes, freeOutsideBytes, diskBytes }: HostSample, at: number): void {
    if (diskBytes === undefined) return;
    const free = freeOutsideBytes ?? freeDiskBytes;
    const perDay = this.#perDay(free, at);
    this.#keep(free, at);
    const enough = Math.max(LEAST, Math.min(diskBytes * SHARE, MOST));
    this.#isScarce = free < enough * (this.#isScarce ? CLEARLY : 1);
    this.#isFast = free < perDay * (this.#isFast ? DAYS_OVER : DAYS);
    // The data has a volume with a limit of its own, and that may be near while the disk has room.
    this.#isOwnScarce =
      freeOutsideBytes !== undefined && freeDiskBytes < LEAST * (this.#isOwnScarce ? CLEARLY : 1);
    const lines = [
      ...(this.#isScarce || this.#isFast
        ? [`The disk of the Mac that Xinu Bot runs on fills up: ${gb(free)} of ${gb(diskBytes)} are free.`]
        : []),
      ...(this.#isFast
        ? [`It lost about ${gb(perDay)} in the last day, and would be full in about ${days(free / perDay)}.`]
        : []),
      ...(this.#isOwnScarce
        ? [`Of the room that is set aside for what Xinu Bot knows and makes, ${gb(freeDiskBytes)} are left.`]
        : []),
    ];
    this.#says = lines.length === 0 ? null : [...lines, THEN].join(' ');
  }

  #keep(free: number, at: number): void {
    const last = this.#read.at(-1);
    if (last !== undefined && at - last.at < HOUR) return;
    this.#read = [...this.#read.filter((r) => at - r.at < DAY + HOUR), { at, free }];
  }

  /**
   * How much less there is in a day, as far as it went in both halves of the last one: something large that was copied
   * once goes on nowhere. Zero until a day is known.
   */
  #perDay(free: number, at: number): number {
    const first = this.#read.findLast((r) => at - r.at >= DAY);
    const middle = this.#read.findLast((r) => at - r.at >= HALF);
    if (first === undefined || middle === undefined) return 0;
    return Math.max(0, 2 * Math.min(first.free - middle.free, middle.free - free));
  }
}

const THEN = 'With less than 5 GB Xinu Bot makes no files and opens no web pages.';
const gb = (bytes: number): string => `${Math.round(bytes / GB)} GB`;
const days = (n: number): string => (n < 1.5 ? 'a day' : `${Math.round(n)} days`);
