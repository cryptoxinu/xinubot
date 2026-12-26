/**
 * What a removed device may still move over this relay. Its key is let in for one thing, to hear from the host that it was
 * removed (R-585): some calls of a few KB each. The figures are held in memory while the key is on a list.
 */
export const FAREWELL_BYTES = 64_000;
const DAY_MS = 86_400_000;

export class Farewells {
  readonly #now: () => number;
  readonly #moved = new Map<string, { day: number; bytes: number }>();

  constructor(now: () => number) {
    this.#now = now;
  }

  #today(key: string): { day: number; bytes: number } {
    const day = Math.floor(this.#now() / DAY_MS);
    const moved = this.#moved.get(key);
    return moved?.day === day ? moved : { day, bytes: 0 };
  }

  hasLeft(key: string): boolean {
    return this.#today(key).bytes < FAREWELL_BYTES;
  }

  /** False: this is more than its share of the day, and is not passed on. */
  move(key: string, bytes: number): boolean {
    const moved = this.#today(key);
    moved.bytes += bytes;
    this.#moved.set(key, moved);
    return moved.bytes <= FAREWELL_BYTES;
  }

  /** Whoever is on no list any more is forgotten. */
  keep(isListed: (key: string) => boolean): void {
    for (const key of this.#moved.keys()) if (!isListed(key)) this.#moved.delete(key);
  }
}
