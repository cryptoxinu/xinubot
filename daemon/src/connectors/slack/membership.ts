/** Request order within one sign-in. A clock can stand still across a departure and a rejoin.
 * These numbers only compare overlapping requests. The watch itself keeps the durable cutoff. */
export class Membership {
  #next = 0;
  #whole = 0;
  readonly #present = new Map<string, number>();
  readonly #absent = new Map<string, number>();

  /** Only the attempt that supplied the answer counts. A retry can follow another room check. */
  request(): { order: number; onLine: () => void } {
    const request = {
      order: 0,
      onLine: () => {
        request.order = ++this.#next;
      },
    };
    return request;
  }

  /** A late positive cannot bring a departed room back into a list. */
  joined(id: string, order: number): boolean {
    const here = this.#present.get(id);
    if (here === undefined && (this.#absent.get(id) ?? this.#whole) > order) return false;
    if (here === undefined || here < order) this.#present.set(id, order);
    this.#absent.delete(id);
    return true;
  }

  isPresent(id: string): boolean {
    return this.#present.has(id);
  }

  /** Every room currently known to be present must occur in a complete list. */
  covers(listed: ReadonlySet<string>): boolean {
    for (const id of this.#present.keys()) if (!listed.has(id)) return false;
    return true;
  }

  /** Only the first negative after discovery needs to invalidate an unpositioned watch.
   * Repeated checks of an absent DM must let the watcher finish its next look. */
  left(id: string, order: number, end: (departed: string[]) => void): boolean {
    if ((this.#present.get(id) ?? 0) > order) return false;
    if ((this.#absent.get(id) ?? this.#whole) > order) return true;
    end(this.#absent.has(id) ? [] : [id]);
    this.#present.delete(id);
    this.#absent.set(id, order);
    return true;
  }

  /** A missing room that a newer request found makes the list incomplete to callers.
   * Other omissions can still be conclusive for settings and queued messages. */
  inventory(
    ids: Set<string>,
    order: number,
    end: (isThere: (id: string) => boolean, departed: string[]) => void,
  ): boolean {
    const departed: string[] = [];
    let whole = true;
    for (const [id, seen] of this.#present) {
      if (ids.has(id)) continue;
      if (seen > order) whole = false;
      else departed.push(id);
    }
    if (order < this.#whole) return whole;
    end((id) => ids.has(id) || (this.#present.get(id) ?? 0) > order, departed);
    for (const id of departed) this.#present.delete(id);
    for (const [id, seen] of this.#absent) if (seen < order) this.#absent.delete(id);
    this.#whole = order;
    return whole;
  }
}
