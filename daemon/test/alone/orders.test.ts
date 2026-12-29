import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard, CardRecord, JsonObject, Today } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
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
  const primary = (seen: Seen): Turn => {
    if (textOf(seen).includes('that you handed on is over')) return says('Ada is done: the second one.');
    return seen.blocks.some((b) => b.type === 'tool_result')
      ? says('Ada has it.')
      : calls({ name: 'task', args: { op: 'handoff', bot: 'ada', body: 'Compare the offers.' } });
  };
  const x = await alone(
    t,
    (seen) => (isAda(seen) ? (done < PARTS ? part(done) : says('The second one.')) : primary(seen)),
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
  const [task, ...again] = d.rows("SELECT state, leg FROM runs WHERE link = 'handoff'");
  assert.deepEqual([task?.['state'], Number(task?.['leg']) > 1, again], ['succeeded', true, []], x.why());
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

test('alone.asks: what needs a yes comes as a push, waits for a month, and goes on where it stood when the yes comes', async (t) => {
  const sent: JsonObject[] = [];
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect', does: (args) => (sent.push(args), words('sent')) } },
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
  await x.d.waited(30 * DAY);
  assert.equal((await x.heard()).filter((p) => p.kind === 'approval').length, 1, 'it is asked once');
  const { parts } = (await x.d.phone.call('GET', '/today')) as unknown as Today;
  assert.deepEqual(
    parts.find((p) => p.name === 'needs_you')?.rows.map((r) => r.title),
    ['One thing waits for your answer'],
  );
  assert.deepEqual([x.run(id).state, sent], ['needs_owner', []]);
  await x.d.approve();
  assert.equal(await x.d.settled(id, 'needs_owner'), 'succeeded', x.why());
  assert.deepEqual([desk.ran.length, sent.length], [1, 1], 'each was done once');
  await x.hears((p) => p.body === 'The board knows.');
});

/** What an order is about, as the shop says it at that moment. */
interface Offer {
  text: string;
  endsAt?: number;
  isGone?: true;
}
for (const [what, then, shows] of [
  [
    'the price is another',
    { text: 'The blue lamp\nPrice: 48 euros' },
    /Before: "Price: 42 euros"\. Now: "Price: 48 euros"\./,
  ],
  [
    'its time has passed',
    { text: 'The blue lamp\nPrice: 42 euros', endsAt: DAY },
    /The time that it is for has passed\./,
  ],
  ['it is not there any more', { text: '', isGone: true }, null],
] as [string, Offer, RegExp | null][])
  test(`alone.late_yes: ${what} when the yes comes, and nothing is done that the owner has not seen`, async (t) => {
    const done: string[] = [];
    let offer: Offer = { text: 'The blue lamp\nPrice: 42 euros' };
    const gone = (): never => {
      throw new XinuError('superseded', 'the lamp is not sold any more');
    };
    const shop = fakeTool(
      'shop',
      {
        reserve: {
          effect: 'external_effect',
          does: () => (done.push(offer.text), words('It is reserved.')),
        },
      },
      {
        facts: () =>
          Promise.try(() => {
            if (offer.isGone) gone();
            const { text, endsAt } = offer;
            return factsOf({
              ...{ target: { shop: 'lamps' }, payload: new TextEncoder().encode(text) },
              ...(endsAt === undefined ? {} : { endsAt }),
            });
          }),
        precheck: () => Promise.try(() => void (offer.isGone && gone())),
      },
    );
    const x = await alone(t, [calls({ name: 'shop', args: { op: 'reserve' } }), says('That is all.')], {
      tools: [shop],
    });
    const { d } = x;
    const id = await x.orders('Reserve the blue lamp.');
    const open = () =>
      d.rows("SELECT id, body ->> '$.rule' AS rule FROM cards WHERE kind = 'approval' AND state = 'open'");
    await until('it asks', () => open().length === 1).catch(() => assert.fail(x.why()));
    const [first] = open();
    const asked = d.host.clock.now();
    await d.waited(3 * DAY);
    offer = then.endsAt === undefined ? then : { ...then, endsAt: asked + then.endsAt };
    await d.approve();
    if (shows === null) {
      assert.equal(await d.settled(id, 'needs_owner'), 'succeeded', x.why());
      assert.match(textOf(d.script.seen.at(-1)), /not sold any more/);
      return assert.deepEqual([done, open()], [[], []]);
    }
    await until('it asks once more', () => open().some((c) => c['id'] !== first?.['id'])).catch(() =>
      assert.fail(x.why()),
    );
    assert.deepEqual([done, open().length], [[], 1]);
    assert.match(String(open()[0]?.['rule']), shows);
    await d.approve();
    assert.equal(await d.settled(id, 'needs_owner'), 'succeeded', x.why());
    assert.deepEqual([done, open()], [[then.text], []]);
  });

test('alone.rest: while a question waits for the owner, the part that does not hang on it goes on to its end', async (t) => {
  const PARTS = 10;
  let done = 0;
  const desk = fakeTool('desk', {
    read: {
      does: () => {
        x.d.later(HOUR);
        return words(`Offer ${++done} is read.`);
      },
    },
  });
  const sent: JsonObject[] = [];
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect', does: (args) => (sent.push(args), words('sent')) } },
    {
      facts: () =>
        Promise.resolve(
          factsOf({ target: { to: 'the board' }, payload: new TextEncoder().encode('At noon') }),
        ),
    },
  );
  const steps = [
    calls({ name: 'task', args: { op: 'handoff', bot: 'ada', body: 'Compare the offers.' } }),
    calls({ name: 'post', args: { op: 'send', text: 'At noon' } }),
  ];
  const x = await alone(
    t,
    (seen) =>
      seen.head.some((h) => h.body.includes('Ada compares offers.'))
        ? done < PARTS
          ? part(done)
          : says('The second one.')
        : (steps.shift() ?? says('That is all.')),
    { tools: [desk, post] },
  );
  const { d } = x;
  for (const module of ['bots', 'delegation']) assert.equal(await d.host.need(module), 'ready');
  d.store.tx((tx) => {
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada compares offers.\n', at: d.host.clock.now() },
    });
  });
  const id = await x.orders('Give the offers to Ada, and tell the board.');
  await until('it asks', () => x.run(id).state === 'needs_owner').catch(() => assert.fail(x.why()));
  await until('Ada is done', () => done === PARTS, 120_000).catch(() => assert.fail(x.why()));
  assert.deepEqual([x.run(id).state, sent], ['needs_owner', []], 'and nobody has answered');
  await d.approve();
  assert.equal(await d.settled(id, 'needs_owner'), 'succeeded', x.why());
  assert.equal(sent.length, 1);
});

test('alone.helper_asks: the question of a bot that was given a part of an order reaches the owner at night too', async (t) => {
  const isAda = (seen: Seen): boolean => seen.head.some((h) => h.body.includes('Ada compares offers.'));
  const ada = (seen: Seen): Turn =>
    textOf(seen).includes('answered')
      ? says('The second one.')
      : calls({ name: 'ask_owner', args: { op: 'ask', prompt: 'Which size?', options: ['Small', 'Large'] } });
  const primary = (seen: Seen): Turn =>
    textOf(seen).includes('that you handed on is over')
      ? says('Ada is done: the second one.')
      : seen.blocks.some((b) => b.type === 'tool_result')
        ? says('Ada has it.')
        : calls({ name: 'task', args: { op: 'handoff', bot: 'ada', body: 'Compare the offers.' } });
  const x = await alone(t, (seen) => (isAda(seen) ? ada(seen) : primary(seen)));
  const { d } = x;
  for (const module of ['bots', 'delegation']) assert.equal(await d.host.need(module), 'ready');
  d.store.tx((tx) => {
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada compares offers.\n', at: d.host.clock.now() },
    });
  });
  await d.waited(13 * HOUR);
  await x.orders('Give it to Ada.');
  await x.hears((p) => p.kind === 'question');
  const [asked] = d.rows("SELECT id, run_id FROM cards WHERE kind = 'question' AND state = 'open'");
  await d.phone.answer(String(asked?.['id']), { option: 'Large' });
  assert.equal(await d.settled(String(asked?.['run_id']), 'needs_owner'), 'succeeded', x.why());
  // Its result makes no sound at night: it stands in the talk, and the line of the morning tells of it.
  const isTold = (): boolean =>
    d.rows("SELECT 1 AS n FROM messages WHERE role = 'bot' AND blocks LIKE '%Ada is done%'").length > 0;
  await until('the talk hears of it', isTold).catch(() => assert.fail(x.why()));
  const morning = async (): Promise<number> =>
    (await x.heard()).filter((p) => p.body.includes('came while it was quiet')).length;
  const zone = (at: number): number => new Date(at).getHours();
  for (let n = 0; zone(d.host.clock.now()) !== 7 && n < 24; n += 1) {
    assert.equal(await morning(), 0, 'the night is quiet');
    assert.ok(!(await x.heard()).some((p) => p.body.includes('Ada is done')));
    await d.waited(HOUR);
  }
  await d.waited(HOUR);
  await x.hears((p) => p.body.includes('came while it was quiet'));
  assert.equal(await morning(), 1);
});

test('alone.asks_killed: the daemon is killed while a question waits, and the answer goes on where the work stood', async (t) => {
  const routine = {
    ...{ name: 'Evening page', slug: 'evening', prompt: 'Write three lines about the day.' },
    why: 'It writes a short piece about the day, and each day is another.',
    trigger: { kind: 'cron', expr: '0 21 * * *', tz: 'owner' },
  };
  const x = await alone(
    t,
    (seen) =>
      seen.blocks.some((b) => b.type === 'tool_result')
        ? says('It comes every evening.')
        : calls({
            name: 'tool_call',
            args: { op: 'call', name: 'schedule', operation: 'create', args: { automation: routine } },
          }),
    // A daemon of its own process has the time of the machine.
    { clockOff: 0 },
  );
  const { d } = x;
  const thread = await d.thread();
  const first = await d.asProcess();
  const { runId } = await d.phone.send(thread, 'Write me three lines each evening.');
  assert.equal(await d.settled(runId as string), 'needs_owner', first.lines().slice(-8).join('\n'));
  d.phone.close();
  first.child.kill('SIGKILL');
  assert.equal((await first.ended).signal, 'SIGKILL');
  const second = await d.asProcess();
  // A daemon in a process of its own keeps its data to itself, so the card is read on the phone, which asks for its news.
  await d.phone.sync();
  const asked = (): ApprovalCard | undefined => {
    const cards = (d.phone.applied() as unknown as { payload: { card?: CardRecord } }[]).flatMap(
      ({ payload: { card } }) => (card?.kind === 'approval' && card.runId === runId ? [card] : []),
    );
    const last = cards.at(-1);
    return last?.state === 'open' ? last.body : undefined;
  };
  await d.approve(asked() ?? assert.fail(`the question is gone: ${second.lines().slice(-8).join('\n')}`));
  assert.equal(await d.settled(runId as string, 'needs_owner'), 'succeeded', second.lines().join('\n'));
  await second.helper.call('daemon.shutdown', {});
  await second.ended;
  assert.equal(d.rows("SELECT 1 FROM automations WHERE slug = 'evening' AND enabled = 1").length, 1);
  assert.equal(d.rows("SELECT 1 FROM actions WHERE tool = 'schedule'").length, 1, 'and it is one act');
});
