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
  /** What was typed for a service that the owner has not signed yet. It is read with the rest, and stored nowhere. */
  readonly #typed = new Map<string, Record<string, string>>();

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
    const b = await this.#stored(id);
    const typed = this.#typed.get(id);
    return typed === undefined ? b : { ...b, entered: { ...b.entered, ...typed } };
  }
  async #stored(id: string): Promise<Bundle> {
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
      const before = await this.#stored(id);
      const typed = this.#typed.get(id);
      if (typed === undefined) {
        const next = fn(before);
        if (next !== null && JSON.stringify(next) !== JSON.stringify(before)) await this.#store(id, next);
        return;
      }
      const next = fn({ ...before, entered: { ...before.entered, ...typed } });
      if (next === null) return;
      // What was typed and is in memory alone stays there, or goes, and gets into the Keychain in no case.
      const { entered = {}, ...rest } = next;
      const isTyped = (name: string): boolean => Object.hasOwn(typed, name);
      const those = Object.entries(entered);
      const [mine, others] = [those.filter(([k]) => isTyped(k)), those.filter(([k]) => !isTyped(k))];
      if (mine.length === 0) this.#typed.delete(id);
      else this.#typed.set(id, Object.fromEntries(mine));
      const left = { ...rest, ...(others.length === 0 ? {} : { entered: Object.fromEntries(others) }) };
      if (JSON.stringify(left) !== JSON.stringify(before)) await this.#store(id, left);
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

  /** The same for a service that the owner has not signed yet: it is gone with this process. */
  hold(id: string, entry: string, value: string): Promise<void> {
    return this.alone(id, () => {
      this.#typed.set(id, { ...this.#typed.get(id), [entry]: value });
      return Promise.resolve();
    });
  }

  delete(id: string): Promise<void> {
    return this.alone(id, () => {
      this.#typed.delete(id);
      return this.#delete(id);
    });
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
      const b = await this.#stored(id);
      const n = Math.max(inForce(), ...Object.keys(b.slots).map(Number)) + 1;
      const { registration: before, ...rest } = b;
      // Whoever has signed in without one is known by the document of this program, and not by the one of before.
      const its = registration ?? (slot.tokens === undefined ? before : undefined);
      const own = its === undefined ? {} : { registration: its };
      await this.#store(id, { ...rest, ...own, slots: { ...b.slots, [n]: slot } });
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
