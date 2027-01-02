import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { entriesFromRows } from '../../src/runtime/input.ts';
import { findCollection } from '../../src/trackers/rows.ts';
import { calls } from '../documents/support/talk.ts';
import { textOf } from '../support/loop-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { says } from '../support/teach-day.ts';
import { trackerDay } from '../trackers/support/day.ts';
import { type CaptureLab, RUNS, captureLab, today } from './support/lab.ts';

const DAYS: Json[] = [
  { name: 'day', type: 'date' },
  { name: 'note', type: 'text' },
];
const define = (collection: string, more: JsonObject = {}): [string, JsonObject] => [
  'tracker',
  { op: 'define', collection, key: ['day'], fields: DAYS, private: false, ...more },
];
const isPrivate = (x: CaptureLab, slug: string): boolean =>
  (x.store.readTx((r) => findCollection(r, 'work', slug)) ?? assert.fail(slug)).schema.private;
const LINE =
  'Days is private from now on, because of what was added to it. Undo shows it to your other bots again.';

/** A bot keeps a tracker that says nothing of health and has one row; another bot looks at it. */
async function keptByAda(t: Parameters<typeof captureLab>[0]) {
  const x = await captureLab(t);
  x.bot('ada');
  x.bot('ben');
  const [thread, other] = [x.chat({ bot: 'ada' }), x.chat({ bot: 'ben' })];
  await x.tell(other, 'Good morning');
  await x.does(thread, 'Make a list of my days', define('days'));
  await x.does(thread, 'Today was sunny', [
    'tracker',
    { op: 'upsert', collection: 'days', key: { day: today(x) }, values: { note: 'sunny' } },
  ]);
  assert.equal(x.records('days').length, 1);
  const seenByBen = (): Promise<string> => x.refused(other, 'query', { collection: 'days' });
  assert.equal(await seenByBen(), 'was done');
  return { x, thread, seenByBen };
}

test('capture.private_later: a field of health or money makes a tracker with rows private at once, and one line with Undo says so', async (t) => {
  for (const field of [
    { name: 'weight', type: 'number' },
    { name: 'cost', type: 'money' },
    { name: 'kind', type: 'select', options: ['migraine', 'none'] },
  ]) {
    const { x, thread, seenByBen } = await keptByAda(t);
    const [made] = await x.does(thread, 'Add one more to it', define('days', { fields: [...DAYS, field] }));
    assert.equal(made?.isError, false, made?.text);
    assert.equal(isPrivate(x, 'days'), true, field.name);
    assert.equal(await seenByBen(), 'not_found: ', field.name);
    assert.deepEqual(x.lines('tracker_private'), [LINE], field.name);

    await x.tapNotice('tracker_private');
    assert.equal(isPrivate(x, 'days'), false, 'only the owner opens it again');
    assert.equal(await seenByBen(), 'was done');
    const { schema } = x.store.readTx((r) => findCollection(r, 'work', 'days')) ?? assert.fail();
    assert.ok(
      schema.fields.some((f) => f.name === field.name),
      'and nothing else is taken back',
    );
    assert.equal(x.records('days').length, 1);
  }
});

test('capture.private_later: a harmless field leaves it open, and a bot that asks for it does not open a private one', async (t) => {
  const { x, thread, seenByBen } = await keptByAda(t);
  const more = (...names: string[]): JsonObject => ({
    fields: [...DAYS, ...names.map((name) => ({ name, type: 'number' }))],
  });
  await x.does(thread, 'Add one more to it', define('days', more('steps')));
  assert.equal(await seenByBen(), 'was done');
  assert.deepEqual(x.lines('tracker_private'), []);

  await x.does(thread, 'Add one more to it', define('days', more('steps', 'weight')));
  assert.equal(isPrivate(x, 'days'), true);
  await x.does(thread, 'Show it to the others', define('days', more('steps')));
  await x.does(
    thread,
    'Show it to the others',
    define('days', { ...more('steps', 'weight'), private: false }),
  );
  assert.equal(isPrivate(x, 'days'), true, 'never the reverse without the owner');
});

test('capture.private_first: whoever writes the first rows, a bot with the tracker, a list or a hand, they decide it', async (t) => {
  const x = await captureLab(t);
  const thread = x.chat();
  await x.does(thread, 'Write that down', define('days', { row: { day: today(x), note: 'migraine' } }));
  assert.equal(x.records('days').length, 1);
  assert.equal(isPrivate(x, 'days'), true, 'the row that comes with it');

  await x.does(thread, 'Make a list of my nights', define('nights'));
  assert.equal(isPrivate(x, 'nights'), false);
  await x.edit({ type: 'upsert', values: { day: today(x), note: 'migraine' } }, 'work/nights');
  assert.equal(x.records('nights').length, 1);
  assert.equal(isPrivate(x, 'nights'), true, 'a row that the owner writes by hand');

  await x.does(thread, 'Write that down', define('walks', { row: { day: today(x), note: 'sunny' } }));
  assert.equal(isPrivate(x, 'walks'), false);
});

test('capture.private_first: of a list that comes in at once each row is looked at, not the first alone', async (t) => {
  const d = await trackerDay(t, [
    calls('tracker', { op: 'define', collection: 'days', key: ['day'], fields: DAYS, private: false }),
    says('It is there.'),
    calls('tracker', { op: 'fill', collection: 'days', source: 'pasted' }),
    says('They are in.'),
  ]);
  const isHidden = (): unknown =>
    d.rows("SELECT json_extract(schema, '$.private') AS few FROM collections WHERE slug = 'days'")[0]?.[
      'few'
    ];
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Make a list of my days'), 'succeeded');
  assert.equal(isHidden(), 0);
  await d.pastes(
    thread,
    'Put these in, please.',
    ['day\tnote', '2026-02-01\tsunny', '2026-02-02\train', '2026-02-03\tmigraine'].join('\n'),
  );
  assert.equal(d.rows("SELECT 1 FROM records WHERE collection = 'days'").length, 3, JSON.stringify(d.told()));
  assert.equal(isHidden(), 1);
});

const ACHES = `${RUNS.replace('ran|run|jogged', 'headache').replace(', unit: km', '')}private: true\n`;
const HIDDEN = 'Something was written down.';

test('capture.history: a bot reads of an entry in a tracker that it may not see only that something was written down', async (t) => {
  const x = await captureLab(t);
  x.tracker('aches', ACHES);
  x.tracker('runs', RUNS);
  x.bot('ada');
  const [thread, first] = [x.chat({ bot: 'ada' }), x.chat()];
  const asked = async (at: string): Promise<string> => {
    await x.tell(at, 'Good morning');
    return textOf(x.script.seen.at(-1));
  };
  for (const at of [thread, first]) {
    assert.equal(await x.hears(at, 'headache 6'), 0);
    assert.equal(await x.hears(at, 'ran 5k'), 0);
    assert.equal(await x.hears(at, 'stop tracking aches'), 0);
    assert.equal(await x.hears(at, 'start tracking aches'), 0);
  }
  const ada = await asked(thread);
  assert.equal(ada.split(HIDDEN).length - 1, 3, ada);
  assert.doesNotMatch(ada, /Aches/);
  assert.match(ada, /Runs: 5 km, today\./, 'and all of one that it may see');

  const own = await asked(first);
  assert.doesNotMatch(own, new RegExp(HIDDEN));
  for (const line of [/Aches: 6, today\./, /Stopped: Aches\./, /Aches: I write it down again\./])
    assert.match(own, line);

  // The same talk, read by the other bot, as when it goes on from there.
  const read = (bot?: string): string =>
    JSON.stringify(
      x.store.readTx((r) =>
        entriesFromRows(r, {
          ...{ threadId: first, after: 0, upTo: Number.MAX_SAFE_INTEGER, about: NO_LABELS },
          ...(bot === undefined ? {} : { bot }),
        }),
      ),
    );
  assert.match(read(), /Aches: 6/);
  assert.doesNotMatch(read('ada'), /Aches/);
  // Once the tracker is gone, nobody knows who might see it.
  x.put({ 'spaces/work/trackers/aches.yaml': null });
  assert.doesNotMatch(read(), /Aches: 6/);
});
