import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, PolicyPendingAnswer } from '@xinu/proto';
import type { Automation } from '../../src/scheduler/automation.ts';
import { registerTriggerSource } from '../../src/scheduler/triggers/port.ts';
import type { Versions } from '../../src/scheduler/versions.ts';
import type { Tool } from '../../src/tools/types.ts';
import { WHY, automation } from '../support/automations.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import type { SignIn } from '../support/sign-in.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { factsOf, fakeTool, words } from '../support/tool-start.ts';
import { Feed } from '../support/triggers-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const HOUR = 60 * 60_000;
const BACKGROUND = {
  ...{ id: 'B', label: 'Another', slug: 'other', wire: 'openai', model: 'small' },
  role: 'background',
} as const satisfies Omit<SignIn, 'baseUrl' | 'keyName'>;
const card = (markdown: string): Turn => calls({ name: 'send_card', args: { op: 'text', markdown } });

async function lab(
  t: TestContext,
  turns: Turn[],
  o: { signIns?: (typeof BACKGROUND)[]; tools?: Tool[]; rules?: () => void; github?: boolean } = {},
) {
  const read: string[] = [];
  const tool = (name: string) =>
    fakeTool(name, { read: { does: () => (read.push(name), words(`the ${name} is blue`)) } });
  const x = await wholeDaemon(t, turns, {
    ...o,
    // Every request holds the bot's own tools, and there is room for two more.
    tools: o.tools ?? [tool('lamp'), tool('door')],
  });
  const versions = (): Versions => x.host.port('automations') as Versions;
  assert.equal(await x.host.need('scheduler'), 'ready', x.lines.slice(-5).join(''));
  const daily = (own: Partial<Automation> = {}): Automation =>
    automation({ slug: 'morning', prompt: 'Write about the lamp.', why: WHY, tools: ['lamp'], ...own });
  return {
    ...{ x, read, daily },
    /** Put in force with the signature of the owner, and that is the only one it needs. */
    make: (a: Automation) =>
      x.store.tx((tx) => {
        const from = { bot: 'primary', by: 'owner', labels: NO_LABELS, given: [] } as const;
        versions().enable(tx, [versions().propose(tx, a, from).ref], 'enable', { deviceId: x.phone.id });
      }),
    /** Something starts it, and it runs to its end. */
    fires: async (key: string): Promise<Record<string, unknown>> => {
      x.store.tx((tx) => {
        const id = { bot: 'primary', slug: 'morning' };
        assert.equal(x.host.port('fire')(tx, id, { key, labels: NO_LABELS }), 'created');
      });
      const row = () => x.rows('SELECT * FROM occurrences WHERE trigger_key = ?', key)[0];
      await until('it is over', () => typeof row()?.['ended_at'] === 'number').catch((e: unknown) => {
        throw new Error(`${JSON.stringify(row())}\n${x.lines.slice(-6).join('')}`, { cause: e });
      });
      const run = x.rows('SELECT * FROM runs WHERE id = ?', String(row()?.['run_id']))[0] ?? {};
      return { ...run, occurrence: row()?.['state'], why: row()?.['reason'] };
    },
  };
}

test('github.tools: the model sees no tools and unsolicited calls never reach the executor', async (t) => {
  const { x, read, make, daily, fires } = await lab(
    t,
    [
      says('The build failed.'),
      says('You can check the build.'),
      calls(
        { name: 'lamp', args: { op: 'read' } },
        { name: 'send_card', args: { op: 'text', markdown: 'Unexpected card' } },
        { name: 'tool_call', args: { op: 'call', name: 'mcp:github:read', operation: 'call', args: {} } },
      ),
    ],
    {
      // The feed of the test stands in the place of the real source, which would bring the same name.
      github: false,
      rules: () => {
        const feed = new Feed();
        feed.names = (_r, _w, keys) => keys.map((k) => `place ${k}`);
        registerTriggerSource('registered:github', feed);
      },
    },
  );
  make(
    daily({
      trigger: {
        ...{ kind: 'event_source', source: { type: 'registered', name: 'github', params: {} } },
        ...{ extract: { type: 'text' }, state: 'new_items', cooldown: 0 },
      },
      tools: [],
    }),
  );
  const plain = await fires('check:1');
  assert.deepEqual([plain['occurrence'], plain['state']], ['done', 'nothing_to_do']);
  assert.deepEqual(x.script.seen[0]?.tools, []);
  const cards = () =>
    x
      .rows(
        "SELECT json_extract(body, '$.markdown') AS says, created_by FROM cards WHERE kind = 'text' ORDER BY rowid",
      )
      .map((row) => ({ ...row }));
  assert.deepEqual(cards(), [{ says: 'The build failed.', created_by: 'engine' }]);
  await x.ask(String(plain['thread_id']), 'What can I do?');
  assert.ok(x.script.seen[1]?.tools.includes('send_card'));
  const run = await fires('check:2');
  assert.equal(run['link_tools'], '[]');
  assert.equal(run['state_reason'], 'policy_blocked');
  assert.deepEqual(
    x.script.seen.slice(2).map((s) => s.tools),
    [[]],
  );
  assert.match(JSON.stringify(x.script.seen[0]?.blocks), /Answer in plain text without tools/);
  assert.deepEqual(read, []);
  assert.deepEqual(x.rows("SELECT id FROM steps WHERE run_id = ? AND kind = 'tool'", String(run['id'])), []);
  // Nothing of what it asked for is on a card. The owner hears that something came, and that no answer did.
  assert.equal(run['occurrence'], 'failed');
  assert.deepEqual(
    cards().map((c) => c['says']),
    [
      'The build failed.',
      '“Look at the shop” has nothing to say about what started it: the model could not finish.\n\nLook for yourself: place check:2',
    ],
  );
});

test('run.session: each firing begins anew, and has the tools that its version names and no other', async (t) => {
  const { x, read, make, daily, fires } = await lab(t, [
    calls({ name: 'lamp', args: { op: 'read' } }, { name: 'door', args: { op: 'read' } }),
    card('The lamp was blue on Monday.'),
    says('Done.'),
    says('Nothing new.'),
  ]);
  make(daily());
  const first = await fires('n:1');
  assert.equal(first['link_tools'], null);
  assert.deepEqual([first['occurrence'], first['state']], ['done', 'succeeded'], x.lines.slice(-8).join(''));
  assert.deepEqual(read, ['lamp']);
  const refused = x.script.seen[1]?.blocks.map((b) => b.body).join('\n') ?? '';
  assert.match(refused, /automation_tools/);
  assert.equal(first['budget_micro'], 50_000);

  // A model runs once in a day at the most, whoever starts it.
  x.later(25 * HOUR);
  const second = await fires('n:2');
  assert.equal(second['occurrence'], 'nothing_to_do');
  assert.equal(second['thread_id'], first['thread_id']);
  const request = JSON.stringify(x.script.seen.at(-1)?.blocks);
  assert.match(request, /Write about the lamp/);
  assert.ok(!request.includes('blue'), request);
  assert.deepEqual(
    x
      .rows('SELECT reason FROM sessions WHERE thread_id = ? ORDER BY session_no', String(first['thread_id']))
      .map((s) => s['reason']),
    ['reset', 'reset'],
  );
  assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
});

test('run.model: the one for the background, the first one when it says so, or its own; and it goes on with those of its bot when that is gone', async (t) => {
  const { x, make, daily, fires } = await lab(
    t,
    [...'abcde'].map((text) => says(text)),
    {
      signIns: [BACKGROUND],
    },
  );
  const asked = (): string | undefined => x.script.seen.at(-1)?.model;
  make(daily());
  await fires('n:1');
  assert.equal(asked(), 'small');
  make(daily({ model: 'primary' }));
  x.later(25 * HOUR);
  await fires('n:2');
  assert.equal(asked(), 'main');
  make(daily({ model: 'primary', models: [{ provider: 'other', model: 'small' }] }));
  x.later(25 * HOUR);
  await fires('n:3');
  assert.equal(asked(), 'small');

  // Its sign-in is taken away.
  x.store.tx((tx) => tx.prepare("DELETE FROM accounts WHERE label = 'Another'").run([]));
  x.later(25 * HOUR);
  await fires('n:4');
  assert.deepEqual([asked(), x.script.seen.length], ['main', 4]);
  x.later(25 * HOUR);
  await fires('n:5');
  assert.deepEqual([asked(), x.script.seen.length], ['main', 5]);
  assert.equal(x.rows("SELECT holds FROM automations WHERE slug = 'morning'")[0]?.['holds'], '[]');
  const told = x.rows(
    "SELECT id, body FROM cards WHERE kind = 'notice' AND body LIKE '%model that was chosen%'",
  );
  assert.equal(told.length, 1, 'told once');
  assert.throws(
    () => make(daily({ models: [{ provider: 'other', model: 'small' }] })),
    /no work without the owner can use/,
  );
});

/** A routine that sends something, asks for each time, and is started by its clock as often as the test says. */
async function asking(t: TestContext, turns: Turn[], more: Partial<Tool> = {}) {
  const sent: string[] = [];
  const outbox = fakeTool(
    'outbox',
    { send: { effect: 'external_effect', does: () => (sent.push('sent'), words('sent')) } },
    more,
  );
  const { x, make, daily } = await lab(t, turns, { tools: [outbox] });
  // The widest right that a bot has does not reach work that nobody watches.
  const wide = { kind: 'bot_permission', key: 'primary.mode', value: 'run_everything' };
  const { pendingId, diffDigest, policyVersion } = (await x.phone.change('POST', '/policy/pending', {
    items: [wide],
  })) as unknown as PolicyPendingAnswer;
  const authority = x.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await x.phone.change('POST', '/policy/confirm', { authority: authority as unknown as Json });
  make(daily({ tools: ['outbox'] }));
  const runs = () => x.rows('SELECT * FROM runs ORDER BY id');
  return {
    ...{ x, sent, runs },
    /** It fires, and its run rests in this state. */
    fires: async (key: string, state: string): Promise<string> => {
      const { length } = runs();
      const id = { bot: 'primary', slug: 'morning' };
      x.store.tx((tx) => x.host.port('fire')(tx, id, { key, labels: NO_LABELS }));
      await until(`${key} is ${state}`, () => runs()[length]?.['state'] === state).catch((e: unknown) => {
        const at = [runs(), x.rows('SELECT * FROM occurrences'), x.rows('SELECT * FROM actions')];
        throw new Error(`${JSON.stringify(at)}\n${x.lines.slice(-6).join('')}`, { cause: e });
      });
      return String(runs()[length]?.['id']);
    },
    open: () => x.rows("SELECT id FROM cards WHERE kind = 'approval' AND state = 'open'").length,
    acts: () => x.rows('SELECT state FROM actions ORDER BY id').map((a) => a['state']),
  };
}
const sends = calls({ name: 'outbox', args: { op: 'send' } });

test('run.unattended_ask: what goes out asks, a yes on the next day still does it, once, and so does one after a month', async (t) => {
  const { x, sent, runs, fires, open, acts } = await asking(t, [
    ...[sends, says('It went.'), sends, says('It went too.')],
  ]);
  const first = await fires('n:1', 'needs_owner');
  assert.deepEqual([runs()[0]?.['attended'], runs()[0]?.['mode']], [0, 'ask']);
  x.later(25 * HOUR);
  x.host.port('engine').notify(String(runs()[0]?.['thread_id']));
  assert.equal(open(), 1);
  await x.approve();
  assert.equal(await x.settled(first, 'needs_owner'), 'succeeded');
  assert.deepEqual([sent, acts()], [['sent'], ['confirmed']]);

  const second = await fires('n:2', 'needs_owner');
  x.later(30 * 24 * HOUR);
  x.host.port('engine').notify(String(runs()[1]?.['thread_id']));
  assert.equal(open(), 1, 'no time takes it from the owner');
  await x.approve();
  assert.equal(await x.settled(second, 'needs_owner'), 'succeeded');
  assert.deepEqual([sent, acts(), open()], [['sent', 'sent'], ['confirmed', 'confirmed'], 0]);
  assert.equal(x.script.seen.length, 4);
});

for (const who of ['a routine', 'an order'] as const)
  test(`run.ran_out: the yes to a kept sign-in has little time, and one tap on the notice has the work of ${who} done then`, async (t) => {
    const { x, sent, fires, open } = await asking(t, [sends, says('It ran out.'), sends, says('It went.')], {
      facts: () => Promise.resolve(factsOf({ risks: ['credential_release'] })),
    });
    const thread = await x.thread();
    const asks = async (): Promise<string> => {
      if (who === 'a routine') return fires('n:1', 'needs_owner');
      const { runId } = await x.phone.send(thread, 'Send it.');
      assert.equal(await x.settled(runId as string), 'needs_owner');
      return runId as string;
    };
    const first = await asks();
    const ranOut = () =>
      x.rows("SELECT id FROM cards WHERE state = 'open' AND body ->> '$.code' = 'approval_ran_out'");
    await x.waited(5 * 60_000 + 1000);
    await x.settled(first, 'needs_owner');
    assert.deepEqual([sent, open(), ranOut().length], [[], 0, 1]);
    await x.waited(24 * HOUR);
    await x.phone.answer(String(ranOut()[0]?.['id']), { action: 'run_now' });
    await until('it asks anew', () => open() === 1);
    await x.approve();
    await until('it went', () => sent.length === 1);
    assert.equal(ranOut().length, 0);
  });

test('run.goes_on_beside: a question that nobody has answered holds up no other time, and a newer one takes its place', async (t) => {
  const { x, sent, runs, fires, open, acts } = await asking(t, [
    ...[sends, says('Nothing today.'), sends, says('It went.')],
  ]);
  const first = await fires('n:1', 'needs_owner');
  x.later(25 * HOUR);
  await fires('n:2', 'nothing_to_do');
  assert.deepEqual([runs()[0]?.['state'], open()], ['needs_owner', 1], 'the question stands');
  assert.notEqual(runs()[0]?.['thread_id'], runs()[1]?.['thread_id']);

  x.later(25 * HOUR);
  const third = await fires('n:3', 'needs_owner');
  await until('the older question is over', () => open() === 1 && runs()[0]?.['state'] === 'cancelled');
  assert.equal(x.rows('SELECT reason FROM occurrences WHERE run_id = ?', first)[0]?.['reason'], 'newer');
  assert.equal(runs()[2]?.['thread_id'], runs()[1]?.['thread_id'], 'a talk that is free is taken again');
  await x.approve();
  assert.equal(await x.settled(third, 'needs_owner'), 'succeeded');
  assert.deepEqual([sent, acts()], [['sent'], ['superseded', 'confirmed']]);
});
