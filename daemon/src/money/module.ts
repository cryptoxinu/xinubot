import type { DaemonModule } from '../host.ts';
import { MoneyRows } from './views/rows.ts';

/** What the owner holds and what moved in their accounts: from their own words and from files they export (L43a). */
export function moneyModule(): DaemonModule {
  return {
    name: 'money',
    core: false,
    requires: ['trackers'],
    wire(h) {
      const rows = new MoneyRows(h.clock);
      h.extend('trackers', (t) => t.keep('money', rows));
    },
  };
}
