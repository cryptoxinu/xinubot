import type { DaemonModule } from '../host.ts';
import { registerReadyView } from '../views/ready.ts';
import { MoneyRows } from './views/rows.ts';
import { MONEY_VIEW, moneyView } from './views/view.ts';

/** What the owner holds and what moved in their accounts: from their own words and from files they export (L43a). */
export function moneyModule(): DaemonModule {
  return {
    name: 'money',
    core: false,
    requires: ['trackers'],
    wire(h) {
      const rows = new MoneyRows(h.clock);
      h.extend('trackers', (t) => t.keep('money', rows));
      registerReadyView(MONEY_VIEW, moneyView);
    },
  };
}
