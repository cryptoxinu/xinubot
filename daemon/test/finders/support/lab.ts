import type { TestContext } from 'node:test';
import type { CardRecord, Today } from '@xinu/proto';
import { attentionModule } from '../../../src/attention/module.ts';
import { todayOf } from '../../../src/attention/today.ts';
import { Finds } from '../../../src/finders/book.ts';
import { findersModule } from '../../../src/finders/module.ts';
import { findsWhere } from '../../../src/finders/rows.ts';
import type { Candidate, Find } from '../../../src/finders/types.ts';
import { Visibility } from '../../../src/gateway/private.ts';
import type { Host } from '../../../src/host.ts';
import { DAY, NINE, type SchedulerLab, schedulerLab } from '../../support/scheduler-lab.ts';

export interface FindLab {
  lab: SchedulerLab;
  finds: Finds;
  offer(c?: Partial<Candidate>): Find;
  sweep(): void;
  all(): Find[];
  cards(): (CardRecord & { kind: 'find' })[];
  /** The rows of Today as one line each. */
  today(): Promise<string[]>;
}
/** A bill that is due in ten days, from nine o'clock on a Monday. */
export const BILL: Candidate = {
  ...{ kind: 'bill', space: 'personal', key: 'power.example:INV-1', alike: 'power.example' },
  ...{
    title: 'Pay €49.00 to Northern Power by Thursday 28 January',
    why: 'A mail of Monday 18 January says so.',
  },
  ...{ clock: NINE + 10 * DAY, showsAt: NINE, endsAt: NINE + 24 * DAY },
  fields: { who: 'Northern Power', domain: 'power.example', day: '2027-01-28', askedAt: NINE },
  from: [{ kind: 'mail', label: 'Northern Power: Your bill' }],
  labels: { spaces: ['personal'], private: true, untrusted: true, privateSources: ['acc_1/t-1'] },
};

/** The scheduler with its reminders, what decides whether anything speaks, and the finders. No mailbox and no calendar. */
export async function findLab(t: TestContext, wire?: (h: Host) => void): Promise<FindLab> {
  let host: Host | null = null;
  const lab = await schedulerLab(t, {
    modules: () => [attentionModule(), findersModule()],
    needs: ['attention', 'finders'],
    wire(h) {
      host = h;
      wire?.(h);
    },
  });
  const finds = new Finds(host as unknown as Host);
  const { b } = lab;
  const x: FindLab = {
    ...{ lab, finds },
    offer(c = {}) {
      const before = new Set(x.all().map((f) => f.id));
      b.tx((t2) => finds.offer(t2, { ...BILL, ...c }));
      const all = x.all();
      return (all.find((f) => !before.has(f.id)) ?? all.at(-1)) as Find;
    },
    sweep: () => b.tx((t2) => finds.sweep(t2)),
    all: () => b.read((r) => findsWhere(r, '1 ORDER BY created_at, id', [])),
    cards: () => b.cards('find') as unknown as ReturnType<FindLab['cards']>,
    async today() {
      const brief = await b.port('brief').compose();
      const day: Today = b.read((r) =>
        todayOf(r, {
          ...{ now: b.clock.now(), seen: new Visibility(r, b.phone.deviceId), brief },
          ...{
            reminders: b.port('reminders'),
            failed: (name) => {
              throw new Error(name);
            },
          },
        }),
      );
      return day.parts.flatMap((p) =>
        p.rows.map((row) => `${p.name}: ${row.title} [${row.actions.join(', ')}]`),
      );
    },
  };
  return x;
}
