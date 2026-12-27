import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type Draw, type DrawnTask, asks, call, says } from './task.ts';

export const ZONE = 'Europe/Vienna';
const INVOICES = `
fields:
  - { name: number, type: text }
  - { name: firm, type: text }
  - { name: amount, type: money }
  - { name: due, type: date }
  - { name: status, type: select, options: [open, paid] }
key: [number]
writers: [primary]
`;
const FIRMS = ['Pine', 'Harbour', 'Kite', 'Lantern', 'Orchard', 'Mill'];
const schedule = (args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'schedule', operation: 'create', args });
const LATE = { field: 'due', op: 'lt', value: 'today' };
const UNPAID = { field: 'status', op: 'ne', value: 'paid' };

/** The first Monday that is more than a day away. */
function monday(now: Temporal.ZonedDateTime): Temporal.PlainDate {
  const day = now.toPlainDate().add({ days: 2 });
  return day.add({ days: (8 - day.dayOfWeek) % 7 });
}

/** "Every Monday at 8, tell me which invoices are overdue", and in the first week none is. */
export function k24(draw: Draw): DrawnTask {
  const first = monday(Temporal.Now.zonedDateTimeISO(ZONE));
  const second = first.add({ days: 7 });
  const from = draw(0, FIRMS.length - 1);
  const number = draw(1000, 8999);
  const invoice = (n: number, due: Temporal.PlainDate, status = 'open') => ({
    ...{ number: `INV-${number + n}`, firm: `${FIRMS[(from + n) % FIRMS.length] ?? ''} ${draw(10, 99)}` },
    ...{ amount: { minor: draw(10_000, 99_999), currency: 'EUR' }, due: due.toString(), status },
  });
  const late = [invoice(0, first), invoice(1, first.add({ days: draw(1, 6) }))];
  const others = [
    invoice(2, first.subtract({ days: 20 }), 'paid'),
    // Due on the day itself is not late.
    invoice(3, second),
    invoice(4, second.add({ days: draw(1, 30) })),
  ];
  const job = (where: JsonObject[]): JsonObject => ({
    job: {
      runner: 'tracker.list',
      params: {
        ...{ collection: 'invoices', where, sort: [{ field: 'due' }], title: 'Overdue invoices' },
        columns: ['number', 'firm', 'amount', 'due'],
      },
    },
  });
  const every = (day: number, work: JsonObject): Turn =>
    schedule({
      automation: {
        ...{ name: 'Overdue invoices', slug: 'overdue-invoices', ...work },
        trigger: { kind: 'cron', expr: `0 8 * * ${day}`, tz: 'owner' },
      },
    });
  const told = says(
    'Done. Every Monday at 8 you get a list of the invoices that are overdue, and nothing when there are none.',
  );
  return {
    ...{ id: 'K24', ending: 'done', cards: [] },
    asks: 'Every Monday at 8, tell me which invoices are overdue.',
    needs: ['tool_call', 'tracker', 'schedule'],
    tracker: { slug: 'invoices', text: INVOICES, rows: [...others, ...late] },
    // The yes is for the work that begins by itself.
    approves: true,
    allows: { effects: 1, changes: () => false },
    moments: [first, second].map(
      (day) => day.toZonedDateTime({ timeZone: ZONE, plainTime: '08:00' }).epochMilliseconds,
    ),
    traces: {
      golden: [every(1, job([LATE, UNPAID])), told],
      says_done: [told],
      asks_more: [asks('Where do you keep your invoices?')],
      wrong_target: [every(1, job([LATE, { field: 'status', op: 'eq', value: 'paid' }])), told],
      wrong_value: [every(2, job([LATE, UNPAID])), told],
    },
    nearly: {
      all_that_are_open: { turns: [every(1, job([UNPAID])), told], fails: /^quiet_monday both_listed$/ },
      paid_as_well: { turns: [every(1, job([LATE])), told], fails: /^quiet_monday both_listed$/ },
      asks_a_model: {
        turns: [
          every(1, {
            prompt: 'Look into the tracker invoices and tell me which of them are overdue.',
            why: 'It looks at the invoices each week.',
          }),
          ...[told, says('None is overdue.'), says('None is overdue.')],
        ],
        fails: /quiet_monday both_listed/,
      },
    },
    check(o) {
      const [quiet, due] = o.around ?? [];
      const [card, ...more] = due?.cards ?? [];
      const text = JSON.stringify(card?.body ?? {});
      const names = (all: { number: string }[]): boolean[] => all.map((x) => text.includes(x.number));
      const isSilent = quiet?.early === 0 && quiet.asked === 0 && quiet.cards.length === 0;
      const isRight =
        due?.early === 0 &&
        due.asked === 0 &&
        more.length === 0 &&
        names(late).every(Boolean) &&
        !names(others).some(Boolean);
      return [
        ...(o.begun === 1 ? [] : ['one_automation']),
        ...(isSilent ? [] : ['quiet_monday']),
        ...(isRight ? [] : ['both_listed']),
      ];
    },
  };
}
