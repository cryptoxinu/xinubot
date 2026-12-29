import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { putBot } from '../support/put-bot.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import {
  HOME,
  READS,
  SAID,
  STEPS,
  atHome,
  calls,
  isAfterTool,
  isIn,
  lastWords,
  noCloudSawIt,
  says,
  walks,
  withSteps,
} from './support/lab.ts';

const SRC = join(import.meta.dirname, '../../src');
const sources = (): [string, string][] =>
  readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => [f, readFileSync(join(SRC, f), 'utf8')]);

/** Each part that asks a model, by the file that does. All go through the one client, which asks the one filter. */
const ASKERS = [
  'memory/pass/ask.ts',
  'pictures/make/maker.ts',
  'pictures/reader.ts',
  'runtime/answer.ts',
  'runtime/declined.ts',
  'second-opinion/ask.ts',
  'tasks/teach/one-call.ts',
  'try/door.ts',
  'voices/writer.ts',
  'wiki/night.ts',
];
test('health.every_asker: whoever asks a model is in this list and says its policy, and only one function makes a policy', () => {
  const all = sources();
  const asks = all.filter(([, text]) => /client(?:\(\))?\s*\.stream\(/.test(text)).map(([f]) => f);
  assert.deepEqual(asks.sort(), ASKERS);
  // A policy is made from labels alone, in one place, so that no part can leave the word on health out.
  const makes = all.filter(([, text]) =>
    /dataClass: (?!DataClass|string)[^\n]*[,?]\s*\n?\s*private:/.test(text),
  );
  assert.deepEqual(
    makes.map(([f]) => f),
    ['runtime/provider-check.ts', 'try/door.ts'],
  );
  // The door of a try-out makes one stricter, and passes on what it says of health.
  assert.match(new Map(all).get('try/door.ts') ?? '', /health: said\.health,/);
});

test('health.no_cloud, health.other_stores: what a run with a number gives to a child, to another bot, or asks to be kept stays with models of this host', async (t) => {
  let step = 0;
  const tries: Turn[] = [
    calls('spawn_task', {
      ...{
        op: 'spawn',
        title: 'Compare',
        instructions: `Compare ${STEPS} with last week.`,
        tools: ['memory'],
      },
    }),
    calls('consult_bot', { op: 'consult', bot: 'ada', question: `Is ${STEPS} a lot?` }),
    calls('memory', { op: 'save', kind: 'fact', subject: 'owner', predicate: 'walked', value: SAID }),
    calls('files', { op: 'write', path: 'notes/walk.md', text: SAID }),
    calls('web_search', { op: 'search', query: `${STEPS} steps` }),
    calls('schedule', { op: 'create', title: SAID, prompt: SAID }),
    calls('task', { op: 'handoff', bot: 'ada', body: SAID }),
  ];
  const answer = (s: Seen): Turn => {
    if (JSON.stringify(s.blocks).includes('<owner_said>')) return says('{"items":[]}');
    const isMain = lastWords(s).includes('How many') || (s.provider === HOME.slug && isAfterTool(s));
    if (s.provider !== HOME.slug) return lastWords(s).includes('How many') ? READS : says('All right.');
    return isMain ? (tries[step++] ?? says(SAID)) : says(SAID);
  };
  const d = await wholeDaemon(t, answer, { signIns: [HOME], background: true });
  await atHome(t, d);
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready');
  d.store.tx((tx) =>
    putBot(d.host, tx, { slug: 'ada', spaces: ['personal'], soul: 'Ada compares.\n', at: Date.now() }),
  );
  await withSteps(d);
  const thread = await d.thread();
  await d.ask(thread, 'How many steps did I walk?');
  // One run is given so many calls, and the rest is tried in the next talk.
  for (let n = 0; n < 3 && step < tries.length; n++)
    await d.ask(await d.thread(), 'How many steps did I walk?');
  assert.ok(step >= tries.length, `it tried ${step}; ${d.lines.slice(-6).join('')}`);
  noCloudSawIt(d);
  assert.ok(d.script.seen.filter((s) => s.provider === HOME.slug).length > 0);

  // Nothing of it was kept where another model reads later.
  for (const table of ['facts', 'chunks', 'automations', 'occurrences', 'tasks', 'wiki_pages', 'records'])
    assert.ok(!isIn(d.rows(`SELECT * FROM ${table}`)), table);
  assert.deepEqual(
    d.rows("SELECT id FROM actions WHERE state = 'confirmed' AND tool IN ('files', 'schedule')"),
    [],
  );

  // Another talk that looks for it finds none of it, whoever asks.
  const looks = await d.thread();
  await d.ask(looks, 'Something else.');
  noCloudSawIt(d);
});

test('health.space: a bot that works in another space than Personal is told no number', async (t) => {
  const turns = (s: Seen): Turn =>
    isAfterTool(s) ? says('I see.') : lastWords(s).includes('steps') ? READS : says('');
  const d = await wholeDaemon(t, turns, { spaces: ['personal', 'work'] });
  await withSteps(d);
  const { thread } = (await d.phone.change('POST', '/threads', {
    bot: 'primary',
    space: 'work',
  })) as unknown as {
    thread: { id: string };
  };
  await d.ask(thread.id, 'How many steps did I walk?');
  assert.match(JSON.stringify(d.script.seen.at(-1)?.blocks), /stay in the space Personal/);
  noCloudSawIt(d);
  assert.equal(d.rows('SELECT run_id FROM health_runs').length, 0);
});

test('health.no_cloud: with the own model gone in the middle of its answer no other goes on, and code says the numbers', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME] });
  const own = await atHome(t, d);
  await withSteps(d);
  await own.close();
  const thread = await d.thread();
  const state = await d.ask(thread, 'How many steps did I walk?');
  noCloudSawIt(d);
  const said = JSON.stringify(d.rows("SELECT blocks FROM messages WHERE role = 'bot'"));
  assert.ok(state === 'succeeded' && /Steps: 48,213/.test(said), `${state}: ${said}`);
});
