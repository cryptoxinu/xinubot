import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls, seen, sends, sendsAll, then } from '../documents/support/talk.ts';
import { until } from '../support/engine-start.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { textOf } from '../../src/trackers/types.ts';
import { trackerDay } from '../trackers/support/day.ts';
import { sends as sendsView } from '../views/lab.ts';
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
  // The log checks use Willow because the alphabet of random run IDs excludes I, L and O.
  const paid = { amount: { minor: -350, currency: 'EUR' }, text: 'Willow Cafe', date: '2024-04-05' };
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
  assert.equal(await d.ask(thread, 'Paid 3.50 euros at Willow Cafe on 5 April 2024'), 'succeeded');
  const csv = (...lines: string[]): Buffer =>
    Buffer.from(['Account name,Current 7,,', ',,,', 'Date,Description,Amount,Currency', ...lines].join('\n'));
  const april = ['05/04/2024,WILLOW CAFE 0123,-3.50,EUR', '06/04/2024,Rent,-900.00,EUR'];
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
  assert.deepEqual(await payments(), [['2024-04-05', 'Willow Cafe', 'WILLOW CAFE 0123', 'owner'], rent]);
  const joined = d.notice('tracker_filled');
  assert.match(
    joined.text,
    /Willow Cafe.*WILLOW CAFE 0123.*are one payment of -3\.50 EUR\. It is one row now\.$/,
  );
  await d.taps(joined.id, 'undo');
  const apart = [
    ['2024-04-05', 'WILLOW CAFE 0123', null, 'file'],
    ['2024-04-05', 'Willow Cafe', null, 'owner'],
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
    'Depot,Willow Foods,10,20.00,2023-02-01,EUR,2024-12-30',
    'Depot,Willow Foods,20,26.00,2024-05-06,EUR,2024-12-30',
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
  assert.doesNotMatch(d.lines.join(''), /Willow|Current 7/i, 'the log holds no value');
  d.script.check();
});

test('daemon.money_which_file: how the days of one file are read is no answer for the next file of the same run', async (t) => {
  const d = await trackerDay(t, [
    ...[fill('april', 'money-transactions'), fill('may', 'money-transactions'), says('Both are in.')],
  ]);
  d.store.tx((tx) => {
    tx.prepare("UPDATE devices SET time_zone = 'Asia/Tokyo'").run([]);
  });
  // Each is of two accounts, so the question names none of them and says the same of both files.
  const csv = (...lines: string[]): Buffer =>
    Buffer.from(['Account,Date,Description,Amount,Currency', ...lines].join('\n'));
  const april = csv('Current 1,05/04/2024,Rent,-3.50,EUR', 'Savings 1,05/04/2024,Phone,-4.50,EUR');
  const may = csv('Current 2,05/04/2024,Books,-5.50,EUR', 'Savings 2,05/04/2024,Tea,-6.50,EUR');
  const questions = (): { id: string; prompt: string; options: string[] }[] =>
    d.rows("SELECT id, body FROM cards WHERE kind = 'question' ORDER BY rowid").map((c) => ({
      ...(JSON.parse(String(c['body'])) as { prompt: string; options: string[] }),
      id: String(c['id']),
    }));
  const run = await sendsAll(d.phone, await d.thread(), 'My two banks', [
    ['april.csv', april],
    ['may.csv', may],
  ]);
  for (const [n, first] of ['day', 'month'].entries()) {
    await until(`question ${n + 1}`, () => questions().length === n + 1);
    const { id, prompt, options } = questions()[n] ?? assert.fail();
    assert.equal(prompt, 'What day is 05/04/2024 in this file?');
    await d.phone.answer(id, { option: options.find((o) => o.includes(`${first} first`)) ?? '' });
  }
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  const { rows } = await d.page('money-transactions');
  assert.deepEqual(rows.map(({ data }) => [data['text'], data['date']]).sort(), [
    ['Books', '2024-05-04'],
    ['Phone', '2024-04-05'],
    ['Rent', '2024-04-05'],
    ['Tea', '2024-05-04'],
  ]);
});

/** A tracker of payments from before code kept anything in it, with what the owner has made of its file. */
const OLDER = `# My own list
fields:
  - { name: account, type: text }
  - { name: date, type: date }
  - { name: amount, type: money }
  - { name: text, type: text }
  - { name: ref, type: text }
  - { name: source, type: select, options: [owner, file, connection] }
  # With whom I share it
  - { name: shared_with, type: text }
key: [account, ref]
writers: [primary]
private: true
`;
const ACCOUNTS = `fields:
  - { name: institution, type: text }
  - { name: name, type: text }
  - { name: balance, type: money }
  - { name: as_of, type: date }
  - { name: source, type: select, options: [owner, file, connection] }
  - { name: kind, type: select, options: [broker, bank, card, other] }
`;
const END = 'key: [institution, name]\nwriters: [primary]\nprivate: true\n';

test('daemon.money_sums: a payment that the bank split is in no sum twice, in the answer and in a view, and an older tracker gets what it needs', async (t) => {
  const paid = { amount: { minor: -10_000, currency: 'EUR' }, text: 'Willow Hotel', date: '2024-04-05' };
  const asks = calls('tracker', { op: 'query', collection: 'money-transactions' });
  const d = await trackerDay(t, [
    calls('tracker', { op: 'upsert', collection: 'money-transactions', key: {}, values: paid }),
    says('Noted.'),
    fill('april', 'money-transactions'),
    says('They are in.'),
    ...[asks, says('1,000 euros, and one payment is left out.')],
    sendsView('view', {
      view: {
        title: 'Paid',
        sources: [{ id: 'paid', name: 'tracker', query: { tracker: 'money-transactions' } }],
        blocks: [
          {
            ...{ type: 'stat', id: 'all', label: 'Paid', unit: 'EUR' },
            value: { rule: 'sum', of: { source: 'paid', field: 'amount' } },
          },
        ],
      },
    }),
    says('Here it is.'),
    ...[asks, says('1,000 euros.')],
    fill('again', 'money-transactions'),
    says('Nothing new.'),
  ]);
  d.tracker('money-transactions', OLDER);
  // The owner once took a field out of this one.
  d.tracker(
    'money-accounts',
    `${ACCOUNTS}  - { name: dates, type: select, options: [day_first, month_first] }\n${END}`,
  );
  d.tracker('money-accounts', ACCOUNTS + END);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Paid 100 euros at Willow Hotel on 5 April 2024'), 'succeeded');
  const lines = [
    '13/04/2024,Rent,-900.00,EUR',
    '06/04/2024,WILLOW HOTEL 0123,-60.00,EUR',
    '06/04/2024,City tax,-40.00,EUR',
  ];
  const csv = ['Account name,Current 7,,', ',,,', 'Date,Description,Amount,Currency', ...lines].join('\n');
  await d.gives(thread, 'My bank', 'april.csv', Buffer.from(csv));

  const file = (slug: string): string =>
    d.store.readTx((r) => d.host.port('homeRepo').view(r)?.read(`spaces/personal/trackers/${slug}.yaml`)) ??
    '';
  const now = file('money-transactions');
  assert.ok(now.startsWith(OLDER.slice(0, OLDER.indexOf('key:'))), now);
  for (const name of ['bank_ref', 'bank_text', 'bank_date', 'bank_amount', 'maybe_same_as', 'other_than'])
    assert.match(now, new RegExp(`name: ${name}, type:`));
  assert.equal(file('money-accounts'), ACCOUNTS + END, 'what the owner took away stays away');

  const [card = assert.fail('nothing was asked')] = d.rows(
    "SELECT id, body FROM cards WHERE kind = 'question' AND state = 'open'",
  );
  const { options } = JSON.parse(String(card['body'])) as { options: string[] };
  assert.equal(options.length, 2);
  const [both = ''] = options;
  assert.match(
    both,
    /^(?=.*WILLOW HOTEL 0123, 2024-04-06, -60\.00 EUR)(?=.*City tax, 2024-04-06, -40\.00 EUR).* \+ /,
  );

  const once = [{ field: 'amount', sum: '-1000.00 EUR', rows: 3 }];
  assert.equal(await d.ask(thread, 'What did I pay?'), 'succeeded');
  const told = d.told();
  assert.deepEqual(told['sums'], once);
  assert.deepEqual((told['leftOut'] as JsonObject)['rows'], 1);
  assert.equal(await d.ask(thread, 'Show it to me'), 'succeeded', d.lines.slice(-8).join(''));
  const [made] = d.rows('SELECT id FROM views ORDER BY id DESC');
  assert.ok(made, seen().slice(-800));
  const { view } = (await d.phone.call('GET', `/views/${String(made['id'])}`)) as unknown as {
    view: { blocks: { value: { result: number; missing?: number } }[] };
  };
  const { result, missing } = view.blocks[0]?.value ?? {};
  assert.deepEqual([result, missing], [-1_000, 1], 'the view says that one amount is not in it');

  await d.phone.answer(String(card['id']), { option: both });
  const rows = async (): Promise<unknown[]> =>
    (await d.page('money-transactions')).rows
      .map(({ data }) => [data['text'], data['source'], textOf(data['bank_ref']).split('\n').length])
      .sort();
  const one = [
    ['Rent', 'file', 1],
    ['Willow Hotel', 'owner', 2],
  ];
  assert.deepEqual(await rows(), one);
  assert.match(d.notice('tracker_filled').text, /WILLOW HOTEL 0123 \(-60\.00 EUR\)/);
  assert.equal(await d.ask(thread, 'And now?'), 'succeeded');
  assert.deepEqual([d.told()['sums'], d.told()['leftOut']], [[{ ...once[0], rows: 2 }], undefined]);
  // One line end more, or it would be the file that is there already.
  await d.gives(thread, 'The same file', 'again.csv', Buffer.from(`${csv}\n`));
  assert.deepEqual(await rows(), one, 'its lines are that one row still');
  assert.doesNotMatch(d.lines.join(''), /Willow|Current 7/i, 'the log holds no value');
  d.script.check();
});
