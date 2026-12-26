import type { JsonObject } from '@xinu/proto';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Bundle, Slot } from './types.ts';

const NAME = 'connector.';
FAULT: defineFaultPoints('connections.bundle', ['slot_stored']);
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (e: unknown): string | null => (e instanceof XinuError ? e.code : null);

/**
 * The secrets of a connection, in the Keychain of the Mac through Xinu Host, and nowhere else. The helper replaces a
 * bundle as a whole, so whoever changes one waits for the one before.
 */
export class Bundles {
  readonly #helper: () => Pick<Helper, 'call'>;
  readonly #turns = new Map<string, Promise<unknown>>();

  constructor(helper: () => Pick<Helper, 'call'>) {
    this.#helper = helper;
  }

  /** One at a time for each bundle. */
  alone<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const before = this.#turns.get(id) ?? Promise.resolve();
    const mine = before.then(fn, fn);
    const kept = mine.catch(() => undefined);
    this.#turns.set(id, kept);
    void kept.then(() => {
      if (this.#turns.get(id) === kept) this.#turns.delete(id);
    });
    return mine;
  }

  async read(id: string): Promise<Bundle> {
    let text: string;
    try {
      text = (await this.#helper().call('system.secret_get', { name: NAME + id })).value;
    } catch (e) {
      if (codeOf(e) === 'not_found') return { slots: {} };
      throw e;
    }
    let read: unknown;
    try {
      read = JSON.parse(text);
    } catch {
      throw new XinuError('tool_failed', 'the secrets of this connection cannot be read');
    }
    return { slots: {}, ...(isObject(read) ? (read as Partial<Bundle>) : {}) };
  }

  /** What `fn` leaves is stored before the answer. Without a change nothing is written. */
  change(id: string, fn: (b: Bundle) => Bundle | null): Promise<void> {
    return this.alone(id, async () => {
      const next = fn(await this.read(id));
      if (next !== null) await this.#store(id, next);
    });
  }
  async #store(id: string, b: Bundle): Promise<void> {
    await this.#helper().call('system.secret_store', { name: NAME + id, value: JSON.stringify(b) });
  }

  /** What the owner has typed. The helper puts it under `entered` and leaves the rest. */
  enter(id: string, entry: string, value: string): Promise<void> {
    return this.alone(id, async () => {
      await this.#helper().call('system.secret_put', { name: NAME + id, value: { entry, value } });
    });
  }

  delete(id: string): Promise<void> {
    return this.alone(id, () => this.#delete(id));
  }
  async #delete(id: string): Promise<void> {
    await this.#helper().call('system.secret_delete', { name: NAME + id });
  }

  /**
   * Stores a slot beside those that are there, under a number above every one of them, and lets `commit` put it in force
   * in the same turn, so that nobody clears it away in between. When that throws or gives null, all is as it was.
   * `inForce`: the number that the row has. The secrets can be gone from the Keychain while the row is not, and a number
   * that comes back would give a new sign-in the name of an old one (`signInOf`).
   */
  add<T>(
    id: string,
    slot: Slot,
    registration: Record<string, string> | undefined,
    { inForce, commit }: { inForce: () => number; commit: (n: number) => T | null },
  ): Promise<T | null> {
    return this.alone(id, async () => {
      const b = await this.read(id);
      const n = Math.max(inForce(), ...Object.keys(b.slots).map(Number)) + 1;
      const own = registration === undefined ? {} : { registration };
      await this.#store(id, { ...b, ...own, slots: { ...b.slots, [n]: slot } });
      FAULT: fault('slot_stored');
      let made: T | null = null;
      try {
        made = commit(n);
        return made;
      } finally {
        // What stays here because the helper is away is taken out at the next start.
        if (made === null) await (isEmpty(b) ? this.#delete(id) : this.#store(id, b)).catch(() => undefined);
      }
    });
  }

  /**
   * Takes out every slot but the one in force, and what was typed when `typed` is set. `now` is asked when its turn has
   * come, for a sign-in may have been put in force meanwhile. Null: nothing is to be cleared.
   */
  only(id: string, now: () => { slot: number; typed: boolean } | null): Promise<void> {
    return this.change(id, (b) => {
      const said = now();
      if (said === null) return null;
      const others = Object.keys(b.slots).some((k) => Number(k) !== said.slot);
      const typed = said.typed && b.entered !== undefined;
      if (!others && !typed) return null;
      const kept = b.slots[said.slot];
      const { entered, ...rest } = b;
      return {
        ...{ ...rest, slots: kept === undefined ? {} : { [said.slot]: kept } },
        ...(typed || entered === undefined ? {} : { entered }),
      };
    });
  }
}
const isEmpty = ({ slots, ...rest }: Bundle): boolean =>
  Object.keys(slots).length === 0 && Object.keys(rest).length === 0;

/** The bundle without what the owner has typed and nobody has accepted yet. */
export function untyped(b: Bundle): Bundle {
  const rest = { ...b };
  delete rest.entered;
  return rest;
}
