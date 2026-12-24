import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Bundle, Slot } from './types.ts';

const NAME = 'connector.';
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
      if (next === null) return;
      const value = JSON.stringify(next);
      await this.#helper().call('system.secret_store', { name: NAME + id, value });
    });
  }

  /** What the owner has typed. The helper puts it under `entered` and leaves the rest. */
  enter(id: string, entry: string, value: string): Promise<void> {
    return this.alone(id, async () => {
      await this.#helper().call('system.secret_put', { name: NAME + id, value: { entry, value } });
    });
  }

  delete(id: string): Promise<void> {
    return this.alone(id, async () => {
      await this.#helper().call('system.secret_delete', { name: NAME + id });
    });
  }

  /** Stores a slot beside those that are there, under a number above every one of them. */
  async add(id: string, slot: Slot, registration?: Record<string, string>): Promise<number> {
    let n = 0;
    await this.change(id, (b) => {
      n = Math.max(0, ...Object.keys(b.slots).map(Number)) + 1;
      const own = registration === undefined ? {} : { registration };
      return { ...b, ...own, slots: { ...b.slots, [n]: slot } };
    });
    return n;
  }

  /** Takes out every slot but this one, and what was typed when `typed` is set. */
  only(id: string, slot: number, o: { typed?: boolean } = {}): Promise<void> {
    return this.change(id, (b) => {
      const others = Object.keys(b.slots).some((k) => Number(k) !== slot);
      const typed = o.typed === true && b.entered !== undefined;
      if (!others && !typed) return null;
      const kept = b.slots[slot];
      const { entered, ...rest } = b;
      return {
        ...{ ...rest, slots: kept === undefined ? {} : { [slot]: kept } },
        ...(typed || entered === undefined ? {} : { entered }),
      };
    });
  }
  drop(id: string, slot: number): Promise<void> {
    return this.change(id, (b) => {
      if (b.slots[slot] === undefined) return null;
      const slots = Object.fromEntries(Object.entries(b.slots).filter(([k]) => Number(k) !== slot));
      return { ...b, slots };
    });
  }
}

/** The bundle without what the owner has typed and nobody has accepted yet. */
export function untyped(b: Bundle): Bundle {
  const rest = { ...b };
  delete rest.entered;
  return rest;
}
