/**
 * Everybody can call the public port, and each answer costs a little money and time. So a caller who has not shown that
 * it is on a list gets few answers: by its address, and all of them together. Addresses are held in memory for a minute
 * or two, those from which a listed key came for a day, so that a crowd cannot keep the owner out. They are written
 * nowhere.
 */

interface Bucket {
  left: number;
  at: number;
}
export interface Pace {
  /** So many at once. */
  burst: number;
  /** So many a second after that. */
  perSecond: number;
}

export const EACH: Pace = { burst: 20, perSecond: 0.5 };
export const ALL: Pace = { burst: 60, perSecond: 5 };
const MAX_ADDRESSES = 1000;
const KNOWN_MS = 86_400_000;

/** One home or one phone has many addresses of the newer kind; they share their first half. */
export function neighbourhood(address: string): string {
  if (!address.includes(':') || address.includes('.')) return address;
  const [head = '', tail] = address.split('::');
  const first = head === '' ? [] : head.split(':');
  const last = tail === undefined || tail === '' ? [] : tail.split(':');
  const gap = tail === undefined ? 0 : Math.max(0, 8 - first.length - last.length);
  return [...first, ...Array<string>(gap).fill('0'), ...last].slice(0, 4).join(':');
}

export class Strangers {
  readonly #now: () => number;
  readonly #all: Bucket;
  readonly #each = new Map<string, Bucket>();
  /** When a listed key came from there last. The oldest is first. */
  readonly #known = new Map<string, number>();

  constructor(o: { now?: () => number } = {}) {
    this.#now = o.now ?? (() => performance.now());
    this.#all = { left: ALL.burst, at: this.#now() };
  }

  #take(bucket: Bucket, pace: Pace): boolean {
    const now = this.#now();
    bucket.left = Math.min(pace.burst, bucket.left + ((now - bucket.at) / 1000) * pace.perSecond);
    bucket.at = now;
    if (bucket.left < 1) return false;
    bucket.left -= 1;
    return true;
  }

  /** A listed key was proven from there, or a list of a host was taken. */
  know(address: string): void {
    const who = neighbourhood(address);
    this.#known.delete(who);
    this.#known.set(who, this.#now());
    const [oldest] = this.#known.keys();
    if (this.#known.size > MAX_ADDRESSES && oldest !== undefined) this.#known.delete(oldest);
  }

  isKnown(address: string): boolean {
    const at = this.#known.get(neighbourhood(address));
    return at !== undefined && this.#now() - at < KNOWN_MS;
  }

  /** False: end it without an answer. */
  mayAsk(address: string): boolean {
    const who = neighbourhood(address);
    const known = this.#each.get(who);
    if (known === undefined && this.#each.size >= MAX_ADDRESSES) this.#forget();
    const bucket = known ?? { left: EACH.burst, at: this.#now() };
    // With so many addresses at once only the common pace is left to hold them.
    if (this.#each.has(who) || this.#each.size < MAX_ADDRESSES || this.isKnown(address))
      this.#each.set(who, bucket);
    // One address that asks too often takes nothing from the others.
    return this.#take(bucket, EACH) && (this.isKnown(address) || this.#take(this.#all, ALL));
  }

  /** Whoever was away long enough to have its whole burst again is as good as new. */
  #forget(): void {
    const whole = (EACH.burst / EACH.perSecond) * 1000;
    for (const [who, bucket] of this.#each) if (this.#now() - bucket.at >= whole) this.#each.delete(who);
  }
}
