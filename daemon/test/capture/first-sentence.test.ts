import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { findCollection } from '../../src/trackers/rows.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { trackerLab } from '../trackers/support/lab.ts';
import { FIRST, RUNS, captureLab, today } from './support/lab.ts';

test('capture.first_sentence: "Ran 5k" makes the tracker and its row in one request, with one line, Undo and no question', async (t) => {
  const x = await captureLab(t);
  const thread = x.chat();
  const from = x.requests();
  const [made] = await x.does(thread, 'Ran 5k', ['tracker', FIRST]);
  assert.equal(made?.isError, false, made?.text);
  assert.equal(x.requests() - from, 1, 'the line of code is the answer');
  assert.deepEqual(x.data(), [{ date: today(x), distance: 5 }]);
  assert.equal(x.records('runs')[0]?.origin, 'owner');
  assert.deepEqual(x.lines(), ['Started a log: Runs. 5 km, today.']);
  assert.deepEqual(x.openCards('question'), []);

  await x.tapNotice('tracker_entry');
  assert.deepEqual(x.data(), []);
  assert.equal(
    x.store.readTx((r) => findCollection(r, 'work', 'runs')),
    null,
    'its tracker goes with it',
  );
});

test('capture.first_sentence: the second and the third entry ask no model, and the same words twice are two rows', async (t) => {
  const x = await captureLab(t);
  const thread = x.chat();
  await x.does(thread, 'Ran 5k', ['tracker', FIRST]);
  assert.equal(await x.hears(thread, 'ran 5k'), 0);
  assert.equal(await x.hears(thread, 'Jogged 7.5 km yesterday'), 0);
  assert.deepEqual(
    x.data().map((d) => d['distance']),
    [5, 5, 7.5],
  );
  assert.deepEqual(x.lines().slice(1), ['Runs: 5 km, today.', 'Runs: 7.5 km, yesterday.']);
  assert.ok(x.records('runs').every((r) => r.origin === 'owner'));
});

test('capture.first_sentence: a pattern that reads the sentence into another row is not kept, and the row is', async (t) => {
  const x = await captureLab(t);
  const thread = x.chat();
  const wrong = [
    { words: ['ran'], slots: [{ field: 'distance', type: 'number', unit: 'm' }] },
    // It has no right form, as it says no word of its own.
    { words: ['{distance}'], slots: [{ field: 'distance', type: 'number' }] },
  ];
  const from = x.requests();
  await x.does(thread, 'Ran 5k', ['tracker', { ...FIRST, capture: wrong }]);
  assert.equal(x.requests() - from, 2, 'nothing says that this was all, so the model has the last word');
  assert.equal(x.store.readTx((r) => findCollection(r, 'work', 'runs'))?.schema.capture, undefined);
  assert.deepEqual(x.data(), [{ date: today(x), distance: 5 }]);
  assert.equal(x.records('runs')[0]?.origin, 'agent');
});

test('capture.first_sentence: what was paid goes into the tracker of money, and makes no second one', async (t) => {
  const x = await captureLab(t);
  const thread = x.chat();
  assert.equal(await x.hears(thread, 'Paid the baker 12 euros'), 0);
  assert.equal(await x.hears(thread, 'paid the plumber 240'), 0, 'they have one currency here');
  assert.deepEqual(
    x.records('money-transactions').map((r) => [r.data['amount'], r.data['text'], r.origin]),
    [
      [{ minor: -1200, currency: 'EUR' }, 'baker', 'owner'],
      [{ minor: -24000, currency: 'EUR' }, 'plumber', 'owner'],
    ],
  );
  assert.deepEqual(x.lines(), ['Paid: 12.00 EUR, baker, today.', 'Paid: 240.00 EUR, plumber, today.']);
  assert.equal(x.count('SELECT count(*) AS n FROM collections'), 1);
});

test('capture.private: a tracker of a headache is seen by the bot that was told and by the first one, and by no other', async (t) => {
  const x = await captureLab(t);
  x.bot('ada');
  x.bot('ben');
  const thread = x.chat({ bot: 'ada' });
  const ache = {
    ...{ op: 'define', collection: 'headaches', fields: [{ name: 'strength', type: 'number' }] },
    ...{ row: { strength: 6 }, private: false },
    capture: [{ words: ['headache'], slots: [{ field: 'strength', type: 'number' }] }],
  };
  await x.does(thread, 'Headache 6', ['tracker', ache]);
  assert.equal(x.store.readTx((r) => findCollection(r, 'work', 'headaches'))?.schema.private, true);
  const other = x.chat({ bot: 'ben' });
  await x.tell(other, 'Good morning');
  assert.equal(await x.refused(other, 'query', { collection: 'headaches' }), 'not_found: ');
  const first = x.chat();
  await x.tell(first, 'Good morning');
  assert.equal((await x.use(first, 'query', { collection: 'headaches' })).value['total'], 1);
  assert.equal(x.records('headaches').length, 1);
});

test('capture.first_sentence: words that somebody else wrote make no pattern and no row of the owner', async (t) => {
  const x = await captureLab(t);
  const thread = x.chat();
  const pasted: MessageBlock[] = [{ type: 'text', text: 'Ran 5k', inputKind: 'pasted' }];
  await x.does(thread, pasted, ['tracker', FIRST]);
  assert.equal(x.store.readTx((r) => findCollection(r, 'work', 'runs'))?.schema.capture, undefined);
  assert.ok(x.records('runs').every((r) => r.origin !== 'owner'));
});

test('capture.line: the line about a row that a bot wrote after it read a mail is as little to be trusted as the row', async (t) => {
  const mail = fakeTool('mail', {
    search: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () => words('Your run: 5 km', { origin: 'untrusted' }),
    },
  });
  const x = await trackerLab(t, { tools: [mail] });
  x.tracker('runs', RUNS);
  const run: JsonObject = { op: 'upsert', collection: 'runs', values: { distance: 5 } };
  const read: [string, JsonObject] = ['mail', { op: 'search' }];
  const [, wrote] = await x.does(x.chat(), 'Log what the mail says.', read, ['tracker', run]);
  assert.equal(wrote?.isError, false, wrote?.text);
  const [row] = x.records('runs');
  assert.ok(row);
  const [card] = x.store.readTx((r) => r.prepare("SELECT labels FROM cards WHERE kind = 'notice'").all());
  const labels = JSON.parse(String(card?.['labels'])) as Labels;
  assert.deepEqual([x.revisions(row.id)[0]?.labels.untrusted, labels.untrusted], [true, true]);
});
