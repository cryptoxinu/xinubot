import { onSpaceOpened } from '../engine/registry.ts';
import type { DaemonModule } from '../host.ts';
import { registerReadyView } from '../views/ready.ts';
import { Payments, onMoneyPair } from './pairs.ts';
import { MoneyRows } from './views/rows.ts';
import { MONEY_VIEW, moneyView } from './views/view.ts';

/** What the owner holds and what moved in their accounts: from their own words and from files they export (L43a). */
export function moneyModule(): DaemonModule {
  let begin = (): void => undefined;
  let unfollow: (() => void) | null = null;
  return {
    name: 'money',
    core: false,
    requires: [],
    wants: ['trackers'],
    wire(h) {
      // Parts that are not core begin spread over the first minute. A payment that comes before does not wait for that.
      let isAwake = false;
      const rows = new MoneyRows(h.clock, () => {
        if (isAwake) return;
        isAwake = true;
        // Behind the transaction of the write, as a beginning looks at the payments in one of its own.
        queueMicrotask(() => {
          h.need('money').catch(() => {
            // All is paused. It begins with the other parts then, and looks at what came in meanwhile.
            isAwake = false;
            h.log.info('money.waits');
          });
        });
      });
      const payments = new Payments({
        ...{ store: () => h.store, clock: h.clock, trackers: () => h.port('trackers') },
      });
      h.extend('trackers', (t) => {
        t.keep('money', rows);
        t.onUndone((tx, change) => payments.undone(tx, change));
      });
      const safely = (work: () => void): void => {
        try {
          work();
        } catch (e) {
          h.log.error('money.pairs', e);
        }
      };
      onMoneyPair();
      registerReadyView(MONEY_VIEW, moneyView);
      onSpaceOpened('money', () => {
        if (unfollow !== null) safely(() => payments.settle());
      });
      begin = () => {
        unfollow = h.store.onCommit((events) => safely(() => payments.saw(events)));
        // What came in while nobody looked, as after a crash between a file and this.
        safely(() => payments.settle());
      };
    },
    work() {
      begin();
      return Promise.resolve();
    },
    stop() {
      unfollow?.();
      unfollow = null;
      return Promise.resolve();
    },
  };
}
