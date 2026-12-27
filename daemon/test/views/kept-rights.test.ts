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
const VIEW: JsonObject = {
  title: 'How things are',
  sources: [
    { id: 'trips', name: 'tracker', query: { tracker: 'trips' } },
    { id: 'money', name: 'usage', query: { show: 'bots', days: 7 } },
    { id: 'parts', name: 'health' },
    { id: 'waits', name: 'waiting' },
  ],
  blocks: [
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
    { type: 'list', id: 'by_bot', source: 'money', rows: [] },
    { type: 'list', id: 'mac', source: 'parts', rows: [] },
    { type: 'list', id: 'open', source: 'waits', rows: [] },
  ],
};
const OF_TRIPS = ['went', 'far', 'ends'];
const OF_STATE = ['by_bot', 'mac', 'open'];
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
    return given(newest("link = 'spawn'"));
  };
  const idsIn = (facts: JsonObject | undefined, name: string): string[] =>
    ((facts?.[name] ?? []) as JsonObject[]).map((b) => String(b['id']));

  // It may read views, and none of what this one is made of.
  const [bare, refused] = await byPart(['send_card'], read, retitle);
  assert.deepEqual(idsIn(bare, 'blocks'), ['note']);
  assert.deepEqual(idsIn(bare, 'mayNotShow'), [...OF_TRIPS, ...OF_STATE]);
  assert.match(String(bare?.['mayNotSays']), /may not read here/);
  assert.match(JSON.stringify(refused), /may not read in this run/);
  assert.doesNotMatch(JSON.stringify([bare, refused]), /Quokkatown|Wombat|412|507/);
  assert.equal(d.rows('SELECT title FROM views')[0]?.['title'], 'How things are');

  // One right opens the rows of its own source and nothing else.
  const [some] = await byPart(['send_card', 'tracker'], read);
  assert.deepEqual(idsIn(some, 'blocks'), ['note', ...OF_TRIPS]);
  assert.deepEqual(idsIn(some, 'mayNotShow'), OF_STATE);
  assert.match(JSON.stringify(some), /Quokkatown/);

  // The bot itself reads all of it, from any conversation.
  const byBot = async (): Promise<JsonObject | undefined> => {
    own.push(read, says('So it is.'));
    assert.equal(await d.ask(await d.thread(), 'What does it say?'), 'succeeded', tail());
    return given(newest('link IS NULL')).at(-1);
  };
  const whole = await byBot();
  assert.deepEqual(idsIn(whole, 'blocks'), ['note', ...OF_TRIPS, ...OF_STATE]);
  assert.equal(whole?.['mayNotShow'], undefined);

  // The tracker is another bot's alone from now on. What was drawn before is still the owner's, and not this bot's.
  d.store.tx((tx) => {
    putBot(d.host, tx, { ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada walks.\n' }, at: Date.now() });
  });
  d.tracker('trips', `${TRIPS.replace('[primary]', '[ada]')}private: true\n`);
  const later = await byBot();
  assert.deepEqual(idsIn(later, 'mayNotShow'), OF_TRIPS, JSON.stringify(later));
  assert.doesNotMatch(JSON.stringify(later), /Quokkatown|Wombat|412|507/);
  const app = (await d.phone.call('GET', `/views/${id}`)) as unknown as { view: View; unread?: string[] };
  assert.deepEqual(app.unread, ['trips']);
  assert.match(JSON.stringify(app.view), /Quokkatown/);
});
