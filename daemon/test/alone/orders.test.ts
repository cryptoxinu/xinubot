import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls, says, textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { factsOf, fakeTool, words } from '../support/tool-start.ts';
import { DAY, HOUR, MINUTE, alone } from './lab.ts';

// What the owner orders goes to its end with no device connected (R-707). Each time the phone sends one message and is gone.

const part = (n: number): Turn => calls({ name: 'desk', args: { op: 'read', n } });

test('alone.order: a hundred steps over more than a day go to their end, and the closed phone hears of it once', async (t) => {
  const PARTS = 100;
  let done = 0;
  const desk = fakeTool('desk', {
    read: {
      does: () => {
        x.d.later(16 * MINUTE);
        return words(`Part ${++done} is read.`);
      },
    },
  });
  const x = await alone(t, () => (done < PARTS ? part(done) : says('All hundred are read.')), {
    tools: [desk],
  });
  const began = x.d.host.clock.now();
  const id = await x.orders('Read all hundred parts.');
  await until('it is over', () => x.run(id).state === 'succeeded', 120_000).catch(() => assert.fail(x.why()));
  assert.ok(x.d.host.clock.now() - began > DAY, 'more than a day has passed');
  assert.equal(desk.ran.length, PARTS, 'nothing is done twice');
  assert.ok((x.run(id).leg ?? 0) >= 3, `${x.run(id).leg} legs`);
  await x.hears((p) => p.kind === 'answer');
  assert.deepEqual(
    (await x.heard()).map((p) => [p.kind, p.body]),
    [['answer', 'All hundred are read.']],
  );
  assert.deepEqual(x.d.rows("SELECT id FROM cards WHERE state = 'open'"), [], 'nobody was asked anything');
});

test('alone.helpers: a bot that was given a part of it works on by itself for more than a day, and its result is told', async (t) => {
  const PARTS = 30;
  let done = 0;
  const desk = fakeTool('desk', {
    read: {
      does: () => {
        x.d.later(HOUR);
        return words(`Offer ${++done} is read.`);
      },
    },
  });
  const isAda = (seen: Seen): boolean => seen.head.some((h) => h.body.includes('Ada compares offers.'));
  const primary = (text: string): Turn => {
    const since = text.slice(text.lastIndexOf('Give it to Ada'));
    if (since.includes('that you handed on is over')) return says('Ada is done: the second one.');
    return since.includes('tool_result')
      ? says('Ada has it.')
      : calls({ name: 'task', args: { op: 'handoff', bot: 'ada', body: 'Compare the offers.' } });
  };
  const x = await alone(
    t,
    (seen) => (isAda(seen) ? (done < PARTS ? part(done) : says('The second one.')) : primary(textOf(seen))),
    { tools: [desk] },
  );
  const { d } = x;
  for (const module of ['bots', 'delegation']) assert.equal(await d.host.need(module), 'ready');
  d.store.tx((tx) => {
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada compares offers.\n', at: d.host.clock.now() },
    });
  });
  await x.orders('Give it to Ada.');
  const isTold = (): boolean =>
    d.rows("SELECT 1 AS n FROM messages WHERE role = 'bot' AND blocks LIKE '%Ada is done%'").length > 0;
  await until('the talk hears of it', isTold, 120_000).catch(() => assert.fail(x.why()));
  assert.equal(desk.ran.length, PARTS);
  await x.hears((p) => p.body.includes('Ada is done'));
});

test('alone.no_model: a model that is away for hours delays an order and loses nothing, and the owner is told why it waits', async (t) => {
  const away = { error: { code: 'provider_capacity', retryAfterMs: 3 * HOUR } } as const;
  const x = await alone(t, [{ events: [away] }, says('Here is your list.')]);
  const id = await x.orders('Make me a list.');
  await until('it waits', () => x.run(id).state === 'needs_owner').catch(() => assert.fail(x.why()));
  assert.deepEqual([x.run(id).needs, x.run(id).reason], ['limit', 'provider']);
  const said = x.d.rows("SELECT blocks FROM messages WHERE role = 'system'").map((m) => String(m['blocks']));
  assert.match(said.join(), /No model can be reached now\. This goes on by itself/);
  await x.d.waited(4 * HOUR);
  await until('it is done', () => x.run(id).state === 'succeeded').catch(() => assert.fail(x.why()));
  await x.hears((p) => p.body === 'Here is your list.');
});

test('alone.asks: what needs a yes comes as a push, waits for days, and goes on where it stood when the yes comes', async (t) => {
  const sent: JsonObject[] = [];
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect', does: (args) => (sent.push(args as JsonObject), words('sent')) } },
    {
      facts: () =>
        Promise.resolve(
          factsOf({ target: { to: 'the board' }, payload: new TextEncoder().encode('At noon') }),
        ),
    },
  );
  const desk = fakeTool('desk', { read: { does: () => words('The room is free.') } });
  const x = await alone(
    t,
    [part(1), calls({ name: 'post', args: { op: 'send', text: 'At noon' } }), says('The board knows.')],
    { tools: [desk, post] },
  );
  const id = await x.orders('Look whether the room is free, and tell the board.');
  await until('it asks', () => x.run(id).state === 'needs_owner').catch(() => assert.fail(x.why()));
  await x.hears((p) => p.kind === 'approval');
  await x.d.waited(3 * DAY);
  assert.deepEqual([x.run(id).state, sent], ['needs_owner', []]);
  await x.d.approve();
  assert.equal(await x.d.settled(id, 'needs_owner'), 'succeeded', x.why());
  assert.deepEqual([desk.ran.length, sent.length], [1, 1], 'each was done once');
  await x.hears((p) => p.body === 'The board knows.');
});
