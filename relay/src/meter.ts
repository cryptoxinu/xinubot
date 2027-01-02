/** What the relay has sent since the start of the month. Only what goes out costs money. */
export interface Used {
  month: string;
  bytes: number;
}

const GB = 1_000_000_000;
/** 40 GB cost 2 dollars at the platform it was written for. */
export const DEFAULT_MONTH_GB = 40;

/** The most the relay may send in a month, from the setting `MONTH_GB`, in bytes. */
export function readLimit(text: string | undefined): number {
  const gb = text === undefined || text === '' ? DEFAULT_MONTH_GB : Number(text);
  if (!Number.isFinite(gb) || gb <= 0 || gb > 10_000) throw new Error('MONTH_GB: a number above 0');
  return gb * GB;
}

export const isMonth = (text: unknown): text is string =>
  typeof text === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(text);

/** Counts a month in UTC, as the platform's bill does. It is kept in memory; a host gives it back after a restart. */
export class Meter {
  readonly limit: number;
  readonly #now: () => number;
  #month: string;
  #bytes = 0;

  constructor(o: { limit: number; now?: () => number }) {
    this.limit = o.limit;
    this.#now = o.now ?? Date.now;
    this.#month = this.#present();
  }

  #present(): string {
    return new Date(this.#now()).toISOString().slice(0, 7);
  }

  #turn(): void {
    const month = this.#present();
    if (month === this.#month) return;
    this.#month = month;
    this.#bytes = 0;
  }

  add(bytes: number): void {
    this.#turn();
    this.#bytes += bytes;
  }

  /** What a host remembers of this month. The larger figure counts. */
  resume(used: Used): void {
    this.#turn();
    if (used.month === this.#month) this.#bytes = Math.max(this.#bytes, used.bytes);
  }

  get used(): Used {
    this.#turn();
    return { month: this.#month, bytes: this.#bytes };
  }

  get isUsedUp(): boolean {
    return this.used.bytes >= this.limit;
  }
}
