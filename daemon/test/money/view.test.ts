import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Block, JsonObject, View } from '@xinu/proto';
import { moneyView } from '../../src/money/views/view.ts';
import { findCollection } from '../../src/trackers/rows.ts';
import { textOf } from '../../src/trackers/types.ts';
import { calls, seen, then, uses } from '../documents/support/talk.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { type TrackerDay, trackerDay } from '../trackers/support/day.ts';
import { eur } from '../trackers/support/lab.ts';
import { exported, moneyLab, pay } from './support.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const upsert = (collection: string, key: JsonObject, values: JsonObject): Turn =>
  calls('tracker', { op: 'upsert', collection, key, values });
const shows = uses('send_card', { op: 'page', view: { ready: 'money' } });
const ids = (v: View): string[] => v.blocks.map((b) => b.id);
const sumsOf = (v: View): unknown[] =>
  v.blocks.flatMap((b) => (b.type === 'stat' ? [[b.label, (b.value as JsonObject)['result']]] : []));
const rowsOf = (v: View, id: string): JsonObject[] => {
  const b: Block | undefined = v.blocks.find((x) => x.id === id);
  return b?.type === 'list' || b?.type === 'table'
    ? (b.rows as unknown as JsonObject[])
    : assert.fail(`no rows in ${id}: ${JSON.stringify(v)}`);
};
/** The view as the phone gets it, and that no model was asked for it. */
async function look(d: TrackerDay): Promise<View> {
  const [row] = d.rows('SELECT id FROM views ORDER BY id DESC');
  assert.ok(row, seen().slice(-1500));
  const before = d.script.seen.length;
  const { view, unread } = (await d.phone.call('GET', `/views/${String(row['id'])}`)) as unknown as {
    view: View;
    unread?: string[];
  };
  assert.deepEqual(unread ?? [], []);
  assert.equal(d.script.seen.length, before, 'no model is asked');
  return view;
}

test('view.money: what the owner holds is a page that code composes, and once kept it has what comes later', async (t) => {
  const d = await trackerDay(t, [
    shows,
    says('Tell me what you hold.'),
    upsert('holdings', { instrument: 'Wren Foods' }, { quantity: 30 }),
    says('Noted.'),
    calls('tracker', { op: 'query', collection: 'holdings' }),
    shows,
    says('Here it is.'),
    then((all) => {
      const source = /in\/bank-\w+\.csv/.exec(all)?.[0] ?? assert.fail('no file');
      return calls('tracker', { op: 'fill', collection: 'money-transactions', source });
    }),
    says('Four payments.'),
  ]);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Show my accounts'), 'succeeded');
  assert.deepEqual(d.rows('SELECT id FROM views'), [], 'there is nothing to show');
  assert.match(seen(), /there is nothing of the money of the owner yet/);

  // More than an entry, which code would write down without the bot.
  assert.equal(await d.ask(thread, 'I hold 30 Wren Foods, as you may know'), 'succeeded');
  assert.equal(await d.ask(thread, 'What do I hold?'), 'succeeded');
  assert.match(seen(), /"toShow":"send_card\.page/, 'the rows say how the owner sees them');
  const first = await look(d);
  assert.deepEqual([first.title, first.lead, ids(first)], ['Money', 'held', ['held']]);
  const [held] = rowsOf(first, 'held');
  assert.deepEqual(held?.['cells'], { instrument: 'Wren Foods', quantity: 30 });
  const table = first.blocks[0];
  assert.deepEqual(
    table?.type === 'table' ? table.columns.map((c) => c.title) : [],
    ['Holding', 'Quantity'],
    'no cost that nobody said, and no worth',
  );

  await d.phone.change('POST', `/views/${first.id}/keep`, { name: 'Money' });
  await d.gives(thread, 'My bank', 'bank.csv', Buffer.from(exported('larkwing-bank.csv')));
  const later = await look(d);
  assert.equal(later.id, first.id);
  assert.ok(later.rev > first.rev);
  assert.deepEqual(ids(later), ['sum_gbp', 'account_list', 'held', 'newest']);
  assert.deepEqual(sumsOf(later), [['On the accounts', 2_543]]);
  const [account] = rowsOf(later, 'account_list');
  assert.deepEqual(
    [account?.['title'], account?.['detail'], account?.['readAt']],
    ['Current 4411', undefined, '2024-03-31'],
    'each figure has its day, and a name stands there once',
  );
  assert.deepEqual(
    rowsOf(later, 'newest').map((r) => [r['title'], r['at']]),
    [
      ['Coffee', '2024-03-20'],
      ['Coffee', '2024-03-20'],
      ['Salary', '2024-03-15'],
      ['Rent', '2024-03-02'],
    ],
  );
  // What the file brought goes, and the page has it no more.
  await d.taps(d.notice('tracker_filled').id, 'undo');
  assert.deepEqual(ids(await look(d)), ['held']);
  d.script.check();
});

test('view.money: currencies are never added together, and what its bot changes is its own from then on', async (t) => {
  const has = (name: string, minor: number, currency: string): Turn =>
    upsert('money-accounts', { name }, { balance: { minor, currency } });
  const d = await trackerDay(t, [
    has('Savings', 1_240_000, 'EUR'),
    says('Noted.'),
    has('Current', 10_050, 'EUR'),
    says('Noted.'),
    has('Travel', 50_000, 'USD'),
    says('Noted.'),
    shows,
    says('Here it is.'),
    then((all) => {
      const id = [...all.matchAll(/vw_\w{26}/g)].at(-1)?.[0] ?? assert.fail('no view');
      return uses('send_card', {
        op: 'change',
        change: { id, rev: 1, ops: [{ op: 'title', title: 'Ours' }] },
      });
    }),
    says('Changed.'),
  ]);
  const thread = await d.thread();
  await d.ask(thread, 'Savings has 12,400 euros');
  await d.ask(thread, 'Current has 100.50 euros');
  await d.ask(thread, 'Travel has 500 dollars');
  assert.equal(await d.ask(thread, 'Show my accounts'), 'succeeded');
  const view = await look(d);
  assert.deepEqual(sumsOf(view), [
    ['On the accounts in EUR', 12_500.5],
    ['On the accounts in USD', 500],
  ]);
  assert.equal(rowsOf(view, 'account_list').length, 3);
  assert.equal(view.ready, 'money');

  assert.equal(await d.ask(thread, 'Call it Ours'), 'succeeded');
  const own = await look(d);
  assert.deepEqual([own.title, own.ready, sumsOf(own)], ['Ours', undefined, sumsOf(view)]);
  d.script.check();
});

test('view.money: a payment that may be there twice has no amount, and the page says why', async (t) => {
  const x = await moneyLab(t);
  const says = (): string[] =>
    x.store.readTx((r) => {
      const [bot = ''] = findCollection(r, 'work', 'money-transactions')?.schema.writers ?? [];
      const { view } = moneyView.make(r, { space: 'work', bot, threadId: 'thr_none' });
      return (view['blocks'] as JsonObject[]).flatMap((b) =>
        b['type'] === 'text' ? [textOf(b['text'])] : [],
      );
    });
  await x.tries('Paid 3.50 euros for coffee', pay({ amount: eur(-350), text: 'coffee' }));
  assert.deepEqual(says(), []);
  x.tx((tx) => {
    x.port('trackers').sheet.write(tx, {
      ...{ space: 'work', collection: 'money-transactions', key: { account: 'Current 7', ref: 'A-1' } },
      values: { text: 'Otter Books', date: x.today(), amount: eur(-350) },
      labels: { ...NO_LABELS, untrusted: true, private: true, spaces: ['work'] },
      evidence: [{ kind: 'file', ref: 'f1:A-1', digest: 'f1', observedAt: x.clock.now() }],
    });
  });
  assert.equal(x.openCards('question').length, 1, 'the owner is asked');
  assert.deepEqual(says(), ['A payment without an amount may be here twice.']);
});
