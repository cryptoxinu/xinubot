import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls, seen, sends, then } from '../documents/support/talk.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { textOf } from '../../src/trackers/types.ts';
import { trackerDay } from '../trackers/support/day.ts';
import { exported } from './support.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const upsert = (key: JsonObject, values: JsonObject): Turn =>
  calls('tracker', { op: 'upsert', collection: 'holdings', key, values });
/** A file is placed under its name and the first signs of its digest. */
const fill = (name: string, collection = 'holdings'): Turn =>
  then((all) => {
    const path = new RegExp(`in/${name}-\\w+\\.csv`).exec(all)?.[0] ?? assert.fail(`no ${name}`);
    return calls('tracker', { op: 'fill', collection, source: path });
  });

test('daemon.money_views: the owner says one holding and sends exports, and the rows are theirs, the files’ and no one else’s', async (t) => {
  const d = await trackerDay(t, [
    upsert({ instrument: 'Wren Foods' }, { quantity: 30 }),
    says('Noted.'),
    fill('first'),
    says('They are in.'),
    calls('tracker', { op: 'query', collection: 'holdings' }),
    says('Three things.'),
    fill('wrong'),
    says('Its total is not right.'),
    fill('newer'),
    says('Changed.'),
    fill('bank', 'money-transactions'),
    says('Four payments.'),
    upsert({ instrument: 'Otter Rail' }, { quantity: 99 }),
    says('Please say it yourself.'),
  ]);
  const thread = await d.thread();
  // More than an entry, so the bot writes the row. One that code reads is the owner's own, and no file replaces it unasked.
  assert.equal(await d.ask(thread, 'I hold 30 Wren Foods, as you may know'), 'succeeded');
  const held = async (): Promise<unknown[]> =>
    (await d.page('holdings')).rows
      .map(({ data }) => [data['account'], data['instrument'], data['quantity'], data['source']])
      .sort();
  assert.deepEqual(await held(), [[undefined, 'Wren Foods', 30, 'owner']]);

  // The day of the export has to be a later one than that of the sentence, as the newest stands.
  const [{ data: said } = assert.fail()] = (await d.page('holdings')).rows;
  const today = textOf(said['as_of']);
  const file = exported('larkwing-holdings.csv').replace('2024-11-30', today);
  const at = 'Larkwing depot';
  await d.gives(thread, 'My export', 'first.csv', Buffer.from(file));
  const first = [
    [at, 'Finch Paper', 100, 'file'],
    [at, 'Otter Rail', 12.5, 'file'],
    [at, 'Wren Foods', 40, 'file'],
  ];
  assert.deepEqual(await held(), first, seen().slice(-800));
  assert.equal(
    d.notice('tracker_filled').text,
    '3 holdings from Larkwing depot, 3,150.00 EUR as the file says. 2 new, 1 changed, 1 left out.',
  );
  assert.equal(await d.ask(thread, 'What do I hold?'), 'succeeded');
  assert.match(seen(), /"instrument":"Finch Paper"/);

  // A file whose total is wrong writes nothing, and the bot is told which check it failed.
  const before = await d.page('holdings');
  await d.gives(thread, 'Another one', 'wrong.csv', Buffer.from(file.replace('3,150.00', '3,250.00')));
  assert.deepEqual(await d.page('holdings'), before);
  assert.match(seen(), /nothing was written: the total in line 11 is not the sum of its lines/);

  const newer = file.replace('OTTR,Otter Rail,12.5,', 'OTTR,Otter Rail,13,');
  await d.gives(thread, 'And the newer one', 'newer.csv', Buffer.from(newer));
  assert.deepEqual((await held())[1], [at, 'Otter Rail', 13, 'file']);
  await d.taps(d.notice('tracker_filled').id, 'undo');
  assert.deepEqual(await held(), first, 'one Undo takes back all of one file');

  await d.gives(thread, 'And my bank', 'bank.csv', Buffer.from(exported('larkwing-bank.csv')));
  assert.equal(d.told()['written'], 4, JSON.stringify(d.told()));
  assert.equal((await d.page('money-transactions')).total, 4);
  const accounts = await d.page('money-accounts');
  assert.deepEqual(
    accounts.rows.map(({ data }) => data),
    [
      {
        ...{ name: 'Current 4411', balance: { minor: 254_300, currency: 'GBP' } },
        ...{ as_of: '2024-03-31', source: 'file' },
      },
    ],
  );
  await d.taps(d.notice('tracker_filled').id, 'undo');
  const { trackers } = (await d.phone.call('GET', '/trackers')) as { trackers: { slug: string }[] };
  assert.deepEqual(
    trackers.map((c) => c.slug),
    ['holdings'],
    'the two trackers that this file had begun go with it',
  );

  // A number that the owner did not say is refused, and nothing of it stands anywhere.
  assert.equal(await d.ask(thread, 'More Otter Rail'), 'succeeded');
  assert.deepEqual(await held(), first);
  assert.match(seen(), /quantity does not stand in the message of the owner/);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
  assert.doesNotMatch(d.lines.join(''), /Otter Rail|Current 4411/, 'the log holds no value');
  d.script.check();
});

test('daemon.money_everyday: a day that reads two ways is asked once for a bank, a payment is one row, and lots stay lots', async (t) => {
  const paid = { amount: { minor: -350, currency: 'EUR' }, text: 'Wren Cafe', date: '2024-04-05' };
  const d = await trackerDay(t, [
    calls('tracker', { op: 'upsert', collection: 'money-transactions', key: {}, values: paid }),
    says('Noted.'),
    fill('april', 'money-transactions'),
    says('They are in.'),
    fill('may', 'money-transactions'),
    says('And those.'),
    fill('lots'),
    says('With their lots.'),
  ]);
  // Neither the zone nor the money says how a day is written.
  d.store.tx((tx) => {
    tx.prepare("UPDATE devices SET time_zone = 'Asia/Tokyo'").run([]);
  });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Paid 3.50 euros at Wren Cafe on 5 April 2024'), 'succeeded');
  const csv = (...lines: string[]): Buffer =>
    Buffer.from(['Account name,Current 7,,', ',,,', 'Date,Description,Amount,Currency', ...lines].join('\n'));
  const april = ['05/04/2024,WREN CAFE 0123,-3.50,EUR', '06/04/2024,Rent,-900.00,EUR'];
  const run = await sends(d.phone, thread, 'My bank', 'april.csv', csv(...april));
  assert.equal(await d.settled(run), 'needs_owner', d.lines.slice(-8).join(''));
  interface Asked {
    prompt: string;
    options: string[];
  }
  const questions = (): (Asked & { id: string })[] =>
    d
      .rows("SELECT id, body FROM cards WHERE kind = 'question' AND state = 'open'")
      .map((c) => ({ ...(JSON.parse(String(c['body'])) as Asked), id: String(c['id']) }));
  const [asked = assert.fail('nothing was asked')] = questions();
  assert.equal(asked.prompt, 'What day is 05/04/2024 in the files of Current 7?');
  assert.equal((await d.page('money-transactions')).total, 1, 'nothing is written before the answer');
  await d.phone.answer(asked.id, { option: asked.options[0] ?? '' });
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));

  const payments = async (): Promise<unknown[]> =>
    (await d.page('money-transactions')).rows
      .map(({ data }) => [data['date'], data['text'], data['bank_text'] ?? null, data['source']])
      .sort();
  const rent = ['2024-04-06', 'Rent', null, 'file'];
  assert.deepEqual(await payments(), [['2024-04-05', 'Wren Cafe', 'WREN CAFE 0123', 'owner'], rent]);
  const joined = d.notice('tracker_filled');
  assert.match(
    joined.text,
    /Wren Cafe.*WREN CAFE 0123.*are one payment of -3\.50 EUR\. It is one row now\.$/,
  );
  await d.taps(joined.id, 'undo');
  const apart = [
    ['2024-04-05', 'WREN CAFE 0123', null, 'file'],
    ['2024-04-05', 'Wren Cafe', null, 'owner'],
    rent,
  ];
  assert.deepEqual(await payments(), apart, 'one Undo makes them two again');

  // The next file of this bank asks nothing, and what the owner took apart stays so.
  await d.gives(thread, 'The next one', 'may.csv', csv(...april, '07/04/2024,Books,-12.00,EUR'));
  assert.deepEqual(await payments(), [...apart, ['2024-04-07', 'Books', null, 'file']]);
  assert.deepEqual(questions(), []);
  assert.deepEqual(
    (await d.page('money-accounts')).rows.map(({ data }) => data),
    [{ name: 'Current 7', dates: 'day_first' }],
  );

  const lots = [
    'Account,Name,Quantity,Average cost,Purchase date,Currency,As of',
    'Depot,Wren Foods,10,20.00,2023-02-01,EUR,2024-12-30',
    'Depot,Wren Foods,20,26.00,2024-05-06,EUR,2024-12-30',
  ];
  await d.gives(thread, 'My depot', 'lots.csv', Buffer.from(lots.join('\n')));
  const held = async (slug: string): Promise<unknown[]> =>
    (await d.page(slug)).rows.map(({ data }) => [data['quantity'], data['bought'] ?? null]).sort();
  assert.deepEqual(await held('holdings'), [[30, null]]);
  assert.deepEqual(await held('holding-lots'), [
    [10, '2023-02-01'],
    [20, '2024-05-06'],
  ]);
  await d.taps(d.notice('tracker_filled').id, 'undo');
  const { trackers } = (await d.phone.call('GET', '/trackers')) as { trackers: { slug: string }[] };
  assert.deepEqual(trackers.map((c) => c.slug).sort(), ['money-accounts', 'money-transactions']);
  assert.doesNotMatch(d.lines.join(''), /Wren|Current 7/i, 'the log holds no value');
  d.script.check();
});
