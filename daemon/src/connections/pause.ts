import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../policy/registries.ts';
import type { Tx } from '../store/index.ts';
import { openOf } from '../store/index.ts';
import type { Calls } from './calls.ts';
import { settleCards } from './cards.ts';
import type { Health } from './health.ts';
import type { Parts } from './parts.ts';
import { descriptorOf } from './registry.ts';
import { changeRow, findRow, isRoot, partRows, rowOf } from './rows.ts';

const KEY = /^connection\.(acc_[0-9A-HJKMNP-TV-Z]{26})\.paused$/;
export const PAUSE_PREFIX = 'connection.';

/** A pause takes one tap on any device; only a signature ends it (rule 25). */
export class Pauses {
  readonly #p: Parts;
  readonly #calls: Calls;
  readonly #health: Health;

  constructor(p: Parts, calls: Calls, health: Health) {
    [this.#p, this.#calls, this.#health] = [p, calls, health];
  }

  /** In `wire`. The change that is signed is the flag of one row, set to false. */
  register(): void {
    onPolicyConfirm('thing_setting', PAUSE_PREFIX, (t, item) => this.#resume(t, item));
    onPolicyChange(
      'thing_setting',
      {
        check: (t, { key, value }) => {
          const id = KEY.exec(key)?.[1];
          const a = id === undefined ? null : findRow(t, id);
          if (a === null) throw new XinuError('not_found', 'there is no such account');
          if (value !== false) throw new XinuError('invalid_argument', 'a pause needs no signature');
          if (!a.paused || a.state === 'removing')
            throw new XinuError('conflict', 'this account is not paused');
        },
        // The row holds the flag. An item that stayed would say "not paused" of a row that is paused again.
        after: (t, items) => {
          const drop = t.prepare("DELETE FROM policy_items WHERE kind = 'thing_setting' AND key = ?");
          for (const { key } of items) drop.run([key]);
        },
      },
      PAUSE_PREFIX,
    );
  }

  /** In the transaction of the route. What runs is ended after the commit, and `stopped` waits for it. */
  pause(t: Tx, id: string): void {
    const a = rowOf(t, id);
    if (a.state === 'removing') throw new XinuError('conflict', 'it is being removed');
    if (a.paused) return;
    changeRow(t, this.#p.clock, id, { paused: true, ends: true });
    this.stopAfter(t, id);
    this.#p.holds()?.hold(t, id);
    for (const x of isRoot(a) ? partRows(t, id) : []) this.#p.holds()?.hold(t, x.id);
    settleCards(t, this.#p.clock);
    this.#p.audit()?.append(t, { kind: 'pause', body: { account: id } });
  }
  /** Everything of this row ends once the transaction is over: its calls, and what its connector keeps open. */
  stopAfter(t: Tx, id: string): void {
    const a = rowOf(t, id);
    const all = isRoot(a) ? [a, ...partRows(t, id)] : [a];
    openOf(t).afterCommit.push(() => {
      for (const x of all)
        void this.#calls.stop(x.id, async () => {
          const d = await descriptorOf(x);
          await d?.stop?.(x, 'paused');
        });
    });
  }

  /** Until nothing of it runs any more, also for whoever asks a second time. */
  async stopped(id: string): Promise<void> {
    const ids = this.#p.store().readTx((r) => [id, ...partRows(r, id).map((x) => x.id)]);
    await Promise.all(ids.flatMap((x) => this.#calls.stopping(x) ?? []));
  }

  #resume(t: Tx, item: Json): void {
    const { key } = item as unknown as ChangedItem;
    const id = KEY.exec(key)?.[1] ?? '';
    const a = changeRow(t, this.#p.clock, id, { paused: false });
    this.#p.audit()?.append(t, { kind: 'resume', body: { account: id } });
    const ids = a.state === 'ok' ? this.#health.goesOn(t, a) : [];
    settleCards(t, this.#p.clock);
    openOf(t).afterCommit.push(() => this.#health.catchUp(ids));
  }
}
