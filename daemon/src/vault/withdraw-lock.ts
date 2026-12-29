import { hideInOrder } from '../policy/standing-marks.ts';
import { findsOf } from '../redact/withheld.ts';
import { EACH_SPACE, type OfSpace, neutral, rewrite } from './withdraw-entry.ts';

/* "Who tried" and what a routine may do without a question, without a value that is noticed late (R-545). */

const OF_MESSAGE = 'LEFT JOIN messages m ON m.id = x.message_id LEFT JOIN threads th ON th.id = m.thread_id';

export const OF_LOCK = {
  owner_attempts: {
    columns: ['who', 'address', 'asked'],
    // The page is one for all spaces, so nothing on it tells the name of an item.
    ...{ from: `owner_attempts x ${EACH_SPACE} ${OF_MESSAGE}`, space: 'k.space', at: 'x.at' },
    change({ t }, x, swaps) {
      rewrite(t, 'owner_attempts', x, ['who', 'asked'], neutral(swaps));
      // Nobody can be blocked at a stand-in.
      if (rewrite(t, 'owner_attempts', x, ['address'], neutral(swaps)).length > 0)
        t.prepare('UPDATE owner_attempts SET address = NULL WHERE rowid = ?').run([Number(x['n'])]);
    },
  },
  text_orders: {
    columns: ['body'],
    ...{ from: `text_orders x ${OF_MESSAGE}`, space: 'x.space', at: 'x.created_at' },
    change({ t }, x, swaps) {
      if (findsOf(swaps)(String(x['body'])).length > 0)
        t.prepare(
          "UPDATE text_orders SET state = 'ending', body = NULL, signature = NULL WHERE rowid = ?",
        ).run([Number(x['n'])]);
    },
  },
  standing_orders: {
    columns: ['people', 'only_this'],
    from: `standing_orders x JOIN automations k ON k.bot = x.bot AND k.slug = x.automation ${OF_MESSAGE}`,
    ...{ space: 'k.space', at: 'x.created_at' },
    // The routine goes on: it is still for the same people and the same site.
    change({ t }, x, swaps) {
      const finds = findsOf(swaps);
      hideInOrder(t, Number(x['n']), (text) => finds(text).length > 0);
    },
  },
} as const satisfies Record<string, OfSpace>;
