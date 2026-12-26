import type { DateRow } from '@xinu/proto';
import type { Store } from '../../store/index.ts';

/**
 * When the build on a phone ends (rule 45). The phone says it with its address. The list of dates raises the one notice,
 * 14 days before, and a newer build moves the date.
 */
export const buildDates = (store: Store): DateRow[] =>
  store.readTx((r) =>
    r
      .prepare(
        `SELECT name, build_expires_at FROM devices
         WHERE kind = 'phone' AND state = 'enrolled' AND build_expires_at IS NOT NULL ORDER BY id`,
      )
      .all()
      .map((d) => ({
        ...{
          kind: 'phone build',
          name: `Xinu Bot on ${String(d['name'])}`,
          at: Number(d['build_expires_at']),
        },
        action: 'Install the newer build on the phone, from TestFlight or from the Mac.',
      })),
  );
