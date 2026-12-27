import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FeatureState, FeaturesAnswer, JsonObject } from '@xinu/proto';
import { startsOn } from '../../src/features/switches.ts';
import { calls, seen, uses } from '../documents/support/talk.ts';
import { Refused, type ScriptedDevice } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { trackerDay } from '../trackers/support/day.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const keeps = (topic: string): Turn =>
  calls('tracker', {
    ...{ op: 'upsert', collection: 'answers', key: { topic, variant: 'short' } },
    values: { text: `About ${topic}`, kind: 'prose' },
  });
const looks = (): Turn => uses('tool_search', { op: 'search', query: 'keep a list of answers in a table' });
const switches = (phone: ScriptedDevice, body: JsonObject): Promise<JsonObject> =>
  phone.change('POST', '/features/trackers', body);
const trackers = async (phone: ScriptedDevice): Promise<FeatureState> => {
  const { features } = (await phone.call('GET', '/features')) as unknown as FeaturesAnswer;
  return features.find((f) => f.id === 'trackers') ?? assert.fail('it is not on trial');
};

test('features.off_now: a part is switched off between two steps of a run, its data stays, and it is there again after', async (t) => {
  // The owner's finger, while the bot is at work.
  const finger = fakeTool('finger', {
    taps: {
      async does() {
        await switches(d.phone, { on: false });
        return words('It is off.');
      },
    },
  });
  const d = await trackerDay(
    t,
    [
      ...[keeps('team'), uses('finger', { op: 'taps' }), keeps('money'), looks(), says('I cannot.')],
      ...[keeps('money'), says('It is there.')],
    ],
    { tools: [finger] },
  );
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Keep both.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(seen(), /policy_blocked: "Lists that bots keep" is on trial and switched off/);
  const { tools } = d.told() as unknown as { tools: { name: string }[] };
  assert.deepEqual(
    tools.filter((x) => x.name === 'tracker'),
    [],
    'a bot is told of a tool that it cannot use',
  );
  // What was kept is still the owner's, to read and to correct.
  const [row, ...others] = (await d.page('answers')).rows;
  assert.ok(row !== undefined && others.length === 0);
  const op = { type: 'upsert', recordId: row.id, rev: row.rev, values: { text: 'We are four.' } };
  await d.phone.change('POST', '/trackers/personal/answers/records', { op });

  // For this one alone, while it stays off for all others.
  const now = (await switches(d.phone, { on: true, bot: 'primary' })) as unknown as FeatureState;
  assert.deepEqual([now.on, now.bots.map((b) => [b.bot, b.on])], [false, [['primary', true]]]);
  assert.equal(await d.ask(thread, 'Now the other.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal((await d.page('answers')).total, 2);
  d.script.check();

  // A word about all of them ends what was said of one.
  await switches(d.phone, { on: false });
  assert.deepEqual(
    (await trackers(d.phone)).bots.map((b) => [b.bot, b.on]),
    [['primary', false]],
  );
  assert.equal(d.rows("SELECT seq FROM events WHERE type = 'features.changed'").length, 3);
});

test('features.owner_only: nothing but a device of the owner turns a switch', async (t) => {
  const d = await trackerDay(t, []);
  const before = await trackers(d.phone);
  assert.equal(before.on, true);
  // The page has the switches of its bots by name.
  assert.ok(before.bots.length > 0 && before.bots.every((b) => b.name !== ''));
  const body = { clientOpId: 'x', on: false };
  const unsigned = await d.phone.raw('POST', '/features/trackers', body, { unsigned: true });
  assert.equal(unsigned.status, 401);
  await assert.rejects(d.phone.change('POST', '/features/policy', { on: false }), isRefused);
  await assert.rejects(switches(d.phone, { on: false, bot: 'nobody' }), isRefused);
  assert.deepEqual(await trackers(d.phone), before);

  // One file writes the switches, and only the module behind the two routes calls it, and what switches all of them off
  // after a rescue. A tool, a file of a bot, a release
  // or a page has no other way.
  const src = join(import.meta.dirname, '../../src');
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
  const having = (what: RegExp): string[] =>
    files.filter((f) => what.test(readFileSync(join(src, f), 'utf8'))).sort();
  assert.deepEqual(having(/(?:INTO|UPDATE|DELETE FROM) feature_switches/), ['features/switches.ts']);
  // The way back reads those of two databases, neither of which is the one that is open here.
  assert.deepEqual(having(/FROM feature_switches/), ['features/switches.ts', 'update/taken.ts']);
  assert.deepEqual(having(/import \{[^}]*\bturn\b[^}]*\} from '[./]*(?:features\/)?switches\.ts'/), [
    'features/after-rescue.ts',
    'features/module.ts',
  ]);
});
const isRefused = (e: unknown): boolean => e instanceof Refused && codeIs('not_found')(e);

test('features.start: until the owner says something a part is on, off, or on for one bot', () => {
  const of = (start: Parameters<typeof startsOn>[0]): boolean[] =>
    ['', 'primary', 'travel'].map((bot) => startsOn(start, bot));
  assert.deepEqual(of('on'), [true, true, true]);
  assert.deepEqual(of('off'), [false, false, false]);
  assert.deepEqual(of({ bot: 'travel' }), [false, false, true]);
});
