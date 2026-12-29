import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, View } from '@xinu/proto';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { trackerDay } from '../trackers/support/day.ts';
import { sends } from './lab.ts';

/** `view.kept_rights` (R-620): whoever reads a kept view gets the rows that they may read themselves, and no others. */

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const TRIPS = `
fields:
  - { name: place, type: text }
  - { name: km, type: number }
key: [place]
writers: [primary]
`;
const TRIPS_ROWS: JsonObject = { id: 'trips', name: 'tracker', query: { tracker: 'trips' } };
const NOTE_AND_TRIPS: JsonObject[] = [
  { type: 'text', id: 'note', text: 'Every trip counts.' },
  { type: 'list', id: 'went', source: 'trips', rows: [] },
  {
    ...{ type: 'stat', id: 'far', label: 'All trips', unit: 'km' },
    value: { rule: 'sum', of: { source: 'trips', field: 'km' } },
  },
  {
    ...{ type: 'stat', id: 'ends', label: 'Trips' },
    value: { rule: 'count', of: { block: 'went' } },
  },
];
const OF_ADA: JsonObject = { title: 'How things are', sources: [TRIPS_ROWS], blocks: NOTE_AND_TRIPS };
const VIEW: JsonObject = {
  title: 'How things are',
  sources: [
    TRIPS_ROWS,
    { id: 'money', name: 'usage', query: { show: 'bots', days: 7 } },
    { id: 'parts', name: 'health' },
    { id: 'waits', name: 'waiting' },
  ],
  blocks: [
    ...NOTE_AND_TRIPS,
    { type: 'list', id: 'by_bot', source: 'money', rows: [] },
    { type: 'list', id: 'mac', source: 'parts', rows: [] },
    { type: 'list', id: 'open', source: 'waits', rows: [] },
  ],
};
const OF_TRIPS = ['went', 'far', 'ends'];
const OF_STATE = ['by_bot', 'mac', 'open'];
/** Whole numbers only, since a time or an id can have the same digits in it. */
const OF_ROWS = /Quokkatown|Wombat|\b(?:412|507)\b/;
const read = sends('change', { change: { id: 'How things are' } });
const retitle = sends('change', {
  change: { id: 'How things are', rev: 1, ops: [{ op: 'title', title: 'All of it' }] },
});

test('view.kept_rights: a part of the work, and later the bot itself, read of a kept view what they may read themselves', async (t) => {
  const own: Turn[] = [];
  const part: Turn[] = [];
  const isPart = (seen: Seen): boolean => textOf(seen).includes('has given you this part');
  const d = await trackerDay(t, (seen) => (isPart(seen) ? part : own).shift() ?? says('Fine.'));
  const tail = (): string => d.lines.slice(-8).join('');
  assert.equal(await d.host.need('delegation'), 'ready', tail());
  d.tracker('trips', TRIPS);
  for (const values of [
    { place: 'Quokkatown', km: 412 },
    { place: 'Wombat Hill', km: 95 },
  ])
    await d.phone.change('POST', '/trackers/personal/trips/records', { op: { type: 'upsert', values } });
  own.push(sends('view', { view: VIEW }), says('Here it is.'));
  assert.equal(await d.ask(await d.thread(), 'How are things?'), 'succeeded', tail());
  const [made] = d.rows('SELECT id FROM views');
  const id = String(made?.['id']);
  await d.phone.change('POST', `/views/${id}/keep`, {});

  const talk = async (bot: string): Promise<string> => {
    const { thread } = await d.phone.change('POST', '/threads', { bot, space: 'personal' });
    return (thread as { id: string }).id;
  };
  /** What the calls of a run gave it, oldest first. */
  const given = (runId: string): JsonObject[] =>
    d
      .rows(
        "SELECT result_blob FROM steps WHERE run_id = ? AND kind = 'tool' AND result_blob IS NOT NULL ORDER BY id",
        runId,
      )
      .map(({ result_blob }) => {
        const bytes = d.host.port('blobs').readNow(String(result_blob));
        const { result } = JSON.parse(new TextDecoder().decode(bytes ?? undefined)) as {
          result: { content: { text: string }[] };
        };
        return JSON.parse(result.content[0]?.text ?? '') as JsonObject;
      });
  const newest = (where: string): string =>
    String(d.rows(`SELECT id FROM runs WHERE ${where} ORDER BY rowid DESC LIMIT 1`)[0]?.['id']);
  /** The bot gives a part of its work away with these tools. */
  const byPart = async (tools: string[], ...turns: Turn[]): Promise<JsonObject[]> => {
    const before = d.rows("SELECT id FROM runs WHERE link = 'spawn'").length;
    part.push(...turns, says('That is all of it.'));
    const args = { op: 'spawn', title: 'The view', instructions: 'Say what the kept view shows.', tools };
    own.push(
      { events: [{ tool_call: { name: 'spawn_task', args } }, { stop: 'tool_calls' }] },
      says('It has begun.'),
    );
    assert.equal(await d.ask(await d.thread(), 'Split it.'), 'succeeded', tail());
    await until(
      'the part is done',
      () => d.rows("SELECT id FROM runs WHERE link = 'spawn' AND state = 'succeeded'").length === before + 1,
    );
    // The bot hears of it in a run of its own, which would take the next turns.
    await until('nothing runs', () => d.rows('SELECT 1 FROM runs WHERE ended_at IS NULL').length === 0);
    return given(newest("link = 'spawn'"));
  };
  /** Every block that is not held back: those of this answer, and those that did not fit in it. */
  const shownIn = (facts: JsonObject | undefined): unknown[] => [
    ...idsIn(facts, 'blocks'),
    ...((facts?.['notHere'] ?? []) as string[]),
  ];
  const idsIn = (facts: JsonObject | undefined, name: string): unknown[] =>
    ((facts?.[name] ?? []) as JsonObject[]).map((b) => b['id']);

  // It may read views, and none of what this one is made of.
  const [bare, refused] = await byPart(['send_card'], read, retitle);
  assert.deepEqual(idsIn(bare, 'blocks'), ['note']);
  assert.deepEqual(idsIn(bare, 'mayNotShow'), [...OF_TRIPS, ...OF_STATE]);
  assert.match(JSON.stringify(bare), /may not read here/);
  assert.match(JSON.stringify(refused), /may not read in this run/);
  assert.doesNotMatch(JSON.stringify([bare, refused]), OF_ROWS);
  assert.equal(d.rows('SELECT title FROM views')[0]?.['title'], 'How things are');

  // One right opens the rows of its own source and nothing else.
  const [some] = await byPart(['send_card', 'tracker'], read);
  assert.deepEqual(idsIn(some, 'blocks'), ['note', ...OF_TRIPS]);
  assert.deepEqual(idsIn(some, 'mayNotShow'), OF_STATE);
  assert.match(JSON.stringify(some), /Quokkatown/);

  /** What a bot reads of its own view of this name, from another conversation. */
  const readBy = async (bot: string): Promise<JsonObject | undefined> => {
    own.push(read, says('So it is.'));
    assert.equal(await d.ask(await talk(bot), 'What does it say?'), 'succeeded', tail());
    return given(newest('link IS NULL')).at(-1);
  };
  const all = ['note', ...OF_TRIPS, ...OF_STATE];
  const whole = await readBy('primary');
  assert.deepEqual(shownIn(whole), all);
  assert.equal(whole?.['mayNotShow'], undefined);

  // Another bot has a view of the same tracker, which is the first bot's alone from then on.
  d.store.tx((tx) => {
    putBot(d.host, tx, { ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada walks.\n' }, at: Date.now() });
  });
  own.push(sends('view', { view: OF_ADA }), says('Here it is.'));
  assert.equal(await d.ask(await talk('ada'), 'How are the trips?'), 'succeeded', tail());
  const hers = String(d.rows("SELECT id FROM views WHERE bot = 'ada'")[0]?.['id']);
  await d.phone.change('POST', `/views/${hers}/keep`, {});
  assert.deepEqual(idsIn(await readBy('ada'), 'blocks'), ['note', ...OF_TRIPS]);
  d.tracker('trips', `${TRIPS}private: true\n`);
  const later = await readBy('ada');
  assert.deepEqual(idsIn(later, 'blocks'), ['note'], JSON.stringify(later));
  assert.deepEqual(idsIn(later, 'mayNotShow'), OF_TRIPS);
  assert.doesNotMatch(JSON.stringify(later), OF_ROWS);
  // What was drawn before is still the owner's, and the first bot may see every tracker.
  const app = (await d.phone.call('GET', `/views/${hers}`)) as unknown as { view: View; unread?: string[] };
  assert.deepEqual(app.unread, ['trips']);
  assert.match(JSON.stringify(app.view), /Quokkatown/);
  assert.deepEqual(shownIn(await readBy('primary')), all);
});
