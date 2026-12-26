const HOUR_MS = 60 * 60_000;
/** A host is asked each minute, so an hour of looks begins a little less than an hour ago. */
const WHOLE_MS = HOUR_MS - 2 * 60_000;
const OF_100 = 95;

interface Look {
  at: number;
  freeBytes: number;
}

/** What a host had free in the last hour, so that nobody is offered for good what fits only now (R-586, point 1). */
export class RoomLooks {
  #looks: Look[] = [];
  #since: number | null = null;

  /** Null: nobody could say, and that counts as no room. */
  saw(at: number, freeBytes: number | null): void {
    this.#since ??= at;
    this.#looks = [...this.#looks.filter((l) => at - l.at < HOUR_MS), { at, freeBytes: freeBytes ?? 0 }];
  }

  /** In 95 of 100 looks of a whole hour so much was free. */
  hadFree(at: number, bytes: number): boolean {
    if (this.#since === null || at - this.#since < WHOLE_MS) return false;
    const looks = this.#looks.filter((l) => at - l.at < HOUR_MS);
    return (
      looks.length > 0 && looks.filter((l) => l.freeBytes >= bytes).length * 100 >= looks.length * OF_100
    );
  }
}
