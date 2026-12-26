import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls, seen, then } from '../documents/support/talk.ts';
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
