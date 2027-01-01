import { type OfSpace, EACH_SPACE, rewrite } from './withdraw-entry.ts';

/* Calls without a value that is noticed late (R-545). A sheet that says something else now is no longer the one that was
   signed or offered, so nothing is dialled for it. A call that runs goes on to its end by what the line was given. */

const ofLines = (table: 'call_lines' | 'call_lines_now'): OfSpace => ({
  columns: ['text'],
  from: `${table} x JOIN call_talks k ON k.call_id = x.call_id JOIN threads th ON th.id = k.thread_id`,
  ...{ space: 'th.space', at: 'x.at' },
  change: ({ t }, x, swaps) => void rewrite(t, table, x, ['text'], swaps),
});

export const OF_CALLS = {
  calls: {
    columns: ['request', 'sheet', 'authority', 'looked', 'note'],
    from: 'calls x JOIN threads th ON th.id = x.thread_id',
    ...{ space: 'x.space', at: 'x.updated_at' },
    change({ t }, x, swaps) {
      rewrite(t, 'calls', x, ['request', 'sheet', 'looked', 'note'], swaps);
      t.prepare(
        `UPDATE calls SET authority = NULL,
           outcome = iif(state IN ('preparing', 'offered', 'signed', 'checked'), 'closed', outcome),
           state = iif(state IN ('preparing', 'offered', 'signed', 'checked'), 'closed', state)
         WHERE rowid = ?`,
      ).run([Number(x['n'])]);
    },
  },
  call_ins: {
    columns: ['number', 'caller', 'note'],
    from: 'call_ins x JOIN threads th ON th.id = x.thread_id',
    ...{ space: 'x.space', at: 'x.updated_at' },
    change: ({ t }, x, swaps) => void rewrite(t, 'call_ins', x, ['number', 'caller', 'note'], swaps),
  },
  call_talks: {
    columns: ['agreed', 'left_open'],
    from: 'call_talks x JOIN threads th ON th.id = x.thread_id',
    ...{ space: 'th.space', at: 'x.created_at' },
    change: ({ t }, x, swaps) => void rewrite(t, 'call_talks', x, ['agreed', 'left_open'], swaps),
  },
  call_lines: ofLines('call_lines'),
  call_lines_now: ofLines('call_lines_now'),
  call_promises: {
    columns: ['what', 'event'],
    from: `call_promises x JOIN call_talks k ON k.call_id = x.call_id JOIN threads th ON th.id = k.thread_id`,
    ...{ space: 'th.space', at: 'x.created_at' },
    change: ({ t }, x, swaps) => void rewrite(t, 'call_promises', x, ['what', 'event'], swaps),
  },
  call_sheets: {
    columns: ['sheet', 'authority'],
    from: `call_sheets x ${EACH_SPACE} LEFT JOIN threads th ON 0`,
    ...{ space: 'k.space', at: 'x.created_at' },
    // What was signed says something else now, so nothing is dialled or answered by it.
    change: ({ t }, x) => void t.prepare('DELETE FROM call_sheets WHERE rowid = ?').run([Number(x['n'])]),
  },
  call_callbacks: {
    columns: ['name', 'number'],
    from: `call_callbacks x ${EACH_SPACE} LEFT JOIN threads th ON 0`,
    ...{ space: 'k.space', at: 'x.created_at' },
    // The next call asks for the name and the number again.
    change: ({ t }, x) => void t.prepare('DELETE FROM call_callbacks WHERE rowid = ?').run([Number(x['n'])]),
  },
} as const satisfies Record<string, OfSpace>;
