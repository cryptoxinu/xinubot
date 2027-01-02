import type { TextWorkOrder } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { entriesIn } from '../memory/people-handles.ts';
import type { Digest, RowPlace } from '../memory/purge/rows.ts';
import type { Row, Tx } from '../store/index.ts';
import { handleOf } from './case.ts';
import { markOf } from './standing-marks.ts';
import type { StandingOnly } from './types.ts';

// What a routine may do without a question names the people whom it is for, and what a purge takes out of that. An order
// counts for exactly the people who stand in it, so one that has nobody left ends: it must never read as one for anybody.

const ENDED =
  'A routine of yours asks you again before it writes, as somebody for whom you had ordered it was forgotten. Open your routines to look at it.';

/** Rows of orders in force end, and one line says so for all of them. */
function end(t: Tx, rows: readonly Row[]): void {
  const gone = t.prepare('DELETE FROM standing_orders WHERE rowid = ?');
  for (const row of rows) gone.run([Number(row['row_no'])]);
  if (rows.some((row) => row['revoked_at'] === null))
    putNotice(t, {
      ...{ code: 'order_ended', text: ENDED, actions: ['open', 'ack'] },
      opens: { place: 'routines' },
    });
}

/** Told of all that a purge takes, while the people among it still have their addresses. */
export function forgetInOrders(t: Tx, refs: readonly string[]): void {
  const people = t
    .prepare(
      `SELECT name, handles FROM entities WHERE id IN (SELECT value FROM json_each(?1))
         OR merged_into IN (SELECT value FROM json_each(?1))`,
    )
    .all([JSON.stringify(refs)]);
  const mark = markOf(t);
  const both = (all: readonly string[]): string[] => all.flatMap((x) => [x, mark(x)]);
  const gone = new Set(both(people.flatMap((e) => entriesIn(e['handles'])).map((h) => handleOf(h.value))));
  const names = new Set(both(people.map((e) => String(e['name']))).map((x) => x.toLowerCase()));
  if (people.length === 0) return;
  // Even one removed participant ends the whole signature. A smaller chat is a different destination.
  for (const row of t.prepare('SELECT id, body FROM text_orders WHERE body IS NOT NULL').all()) {
    const order = JSON.parse(String(row['body'])) as TextWorkOrder;
    if ((order.destinations ?? [order]).some((d) => d.participants.some((h) => gone.has(handleOf(h)))))
      t.prepare("UPDATE text_orders SET state='ending', body=NULL, signature=NULL WHERE id=?").run([
        String(row['id']),
      ]);
  }
  const rows = t
    .prepare('SELECT rowid AS row_no, people, only_this, revoked_at FROM standing_orders')
    .all()
    .map((row) => {
      const { pays } = JSON.parse(String(row['only_this'])) as StandingOnly;
      // Whom it pays stands there by name: such an order is for nobody else.
      const isPaid = pays?.names.some((n) => names.has(n.toLowerCase())) === true;
      const all = JSON.parse(String(row['people'])) as string[];
      const left = isPaid ? [] : all.filter((who) => !gone.has(who));
      return { row, left, isLess: isPaid || left.length < all.length };
    })
    .filter(({ isLess }) => isLess);
  const put = t.prepare('UPDATE standing_orders SET people = ? WHERE rowid = ?');
  for (const { row, left } of rows)
    if (left.length > 0) put.run([JSON.stringify(left), Number(row['row_no'])]);
  end(
    t,
    rows.filter(({ left }) => left.length === 0).map(({ row }) => row),
  );
}

// The people may have changed between the preview of a purge and its confirmation.
export const orderKey = (row: Row, digest: Digest): string =>
  digest(
    ['bot', 'automation', 'own_id', 'digest', 'tool', 'operation', 'account', 'only_this', 'message_id']
      .map((c) => String(row[c]))
      .join('\n'),
  );

/** Named by itself, or by the account that it acts with. */
export const orderRows: readonly RowPlace[] = [
  {
    ...{ name: 'text_orders.body', table: 'text_orders', kind: 'permission', ids: 'txo:' },
    ...{ key: 'x.id', at: 'x.created_at', title: "'A signed text order'" },
    remove(t, keys) {
      for (const id of keys)
        t.prepare(
          "UPDATE text_orders SET state = 'ending', body = NULL, signature = NULL WHERE id = ? AND state <> 'ended'",
        ).run([id]);
    },
  },
  {
    ...{ name: 'standing_orders.people standing_orders.only_this', table: 'standing_orders' },
    ...{ kind: 'permission', ids: 'sto:' },
    key: orderKey,
    ...{ at: 'x.created_at', title: "'What a routine may do without a question'" },
    remove: (t, _, __, rows) => {
      end(t, rows);
    },
  },
];
