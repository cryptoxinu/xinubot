import type { VaultChooseResult } from '@xinu/proto';
import { fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { type Wanted, adopt, again, noteChoice, unsettled, writeChoice } from './choice.ts';

/** A signed choice, or one that lets bots do less, on its way. `held` is null while Xinu Host has not answered. */
export interface Chosen {
  want: Wanted;
  held: VaultChooseResult | null;
}

interface Parts {
  store: () => Store;
  helper: () => Helper | null;
  clock: () => Clock;
  audit: () => AuditSink;
  log: () => Logger;
  /** Tries `settle` again in a while. */
  later: () => void;
}

const away = (): XinuError =>
  new XinuError('vault_unavailable', 'The vault on your Mac does not answer. Try again later.');
/** Xinu Host holds something else than the row says. */
const DIFFERS: ReadonlySet<string> = new Set(['conflict', 'needs_approval']);

/** Brings the choices in the rows and those that Xinu Host holds together. A release is checked against the latter. */
export class Choices {
  readonly #o: Parts;
  /** Those that wait for Xinu Host at this moment. `settle` would take them for left behind. */
  readonly #underWay = new Map<string, number>();

  constructor(o: Parts) {
    this.#o = o;
  }

  /**
   * What lets bots do more is refused while Xinu Host does not answer. What lets them do less is not: the row says it at
   * once, marked as closing, and it is brought to Xinu Host as soon as that is back (VK-5).
   */
  async choose(by: string, read: (t: Tx) => Wanted): Promise<Chosen> {
    const { store, helper, clock, audit, later } = this.#o;
    const host = helper();
    const want = store().tx((t) => {
      const w = read(t);
      if (host === null && w.signed !== undefined) throw away();
      noteChoice(t, w, { clock: clock(), audit: audit(), by });
      return w;
    });
    FAULT: fault('vault.choice_noted');
    if (want.signed === undefined) {
      this.#count(want.item, 1);
      const held = await this.#bring(want)
        .catch((e: unknown) => {
          this.#o.log().error('vault.choice_waits', e, { item: want.item });
          later();
          return null;
        })
        .finally(() => this.#count(want.item, -1));
      FAULT: fault('vault.choice_held');
      return { want, held };
    }
    if (host === null) throw away();
    this.#count(want.item, 1);
    try {
      const held = await host.call('vault.choose', want.call);
      FAULT: fault('vault.choice_held');
      return { want, held };
    } catch (e) {
      // Xinu Host may hold it all the same, or a newer one.
      later();
      throw e;
    } finally {
      this.#count(want.item, -1);
    }
  }
  async #bring(want: Wanted): Promise<VaultChooseResult> {
    const host = this.#o.helper();
    if (host === null) throw away();
    return host.call('vault.choose', want.call);
  }
  #count(item: string, n: number): void {
    const now = (this.#underWay.get(item) ?? 0) + n;
    if (now > 0) this.#underWay.set(item, now);
    else this.#underWay.delete(item);
  }

  /** Each start does it as well. It throws when one of them is still open at the end. */
  async settle(): Promise<void> {
    const failed: unknown[] = [];
    for (const { item, isGone } of this.#o.store().readTx(unsettled)) {
      if (this.#underWay.has(item)) continue;
      // One that Xinu Host refuses holds up none of the others.
      await (isGone ? this.#forget(item) : this.#again(item)).catch((e: unknown) => failed.push(e));
    }
    if (failed.length > 0) throw failed[0];
  }

  /**
   * An item was removed just now, or a value of it. While Xinu Host does not answer, the row waits for it. Where another
   * value is left, only what the row says of the choice goes there.
   */
  async removed(item: string): Promise<void> {
    // A repeated request, or a start since then.
    const its = this.#o
      .store()
      .readTx(unsettled)
      .find((x) => x.item === item);
    if (its === undefined) return;
    if (!its.isGone) return this.#o.later();
    await this.#forget(item).catch((e: unknown) => {
      this.#o.log().error('vault.forget_waits', e, { item });
      this.#o.later();
    });
  }

  /** From then on Xinu Host takes no choice for this id any more (VK-14). */
  async #forget(item: string): Promise<void> {
    const host = this.#o.helper();
    if (host === null) throw away();
    await host.call('vault.forget', { item });
    this.#o.store().tx((t) => {
      t.prepare("UPDATE vault_items SET choice_state = 'held' WHERE id = ?").run([item]);
    });
  }

  async #again(item: string): Promise<void> {
    const { store, helper, clock, audit } = this.#o;
    const one = async (): Promise<void> => {
      const want = store().readTx((r) => again(r, item));
      const held = await this.#bring(want);
      store().tx((t) => writeChoice(t, want, held, { clock: clock(), audit: audit(), by: 'start' }));
    };
    try {
      await one();
    } catch (e) {
      if (!(e instanceof XinuError && DIFFERS.has(e.code))) throw e;
      const { chosen } = (await helper()?.call('vault.keys', { item })) ?? {};
      if (chosen === undefined) throw e;
      store().tx((t) => adopt(t, item, chosen));
      // Now with the number that Xinu Host has.
      await one();
    }
  }
}
