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
import { fakeTool, words } from '../support/tool-start.ts';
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
  o: { signIns?: (typeof BACKGROUND)[]; tools?: Tool[]; rules?: () => void } = {},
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

test('run.model: the one for the background, the first one when it says so, or its own; and it stands still when that is gone', async (t) => {
  const { x, make, daily, fires } = await lab(t, [says('a'), says('b'), says('c')], {
    signIns: [BACKGROUND],
  });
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
  const last = await fires('n:4');
  assert.deepEqual([last['occurrence'], last['why'], x.script.seen.length], ['skipped', 'model', 3]);
  const [held] = x.rows("SELECT holds FROM automations WHERE slug = 'morning'");
  assert.match(String(held?.['holds']), /"model"/);
  const told = x.rows(
    "SELECT id, body FROM cards WHERE kind = 'notice' AND body LIKE '%model that was chosen%'",
  );
  assert.equal(told.length, 1);
  // The card says it, and once that is put away the inbox still has it.
  const items = async () => (await x.phone.call('GET', '/inbox'))['items'] as Record<string, unknown>[];
  assert.deepEqual(await items(), []);
  x.store.tx((tx) => tx.updateCard(String(told[0]?.['id']), { state: 'resolved', resolvedBy: null }));
  const [item, ...others] = await items();
  assert.deepEqual(
    [item?.['kind'], item?.['slug'], item?.['text'], others],
    ['automation', 'morning', 'The model that was chosen for it is gone.', []],
  );
  assert.throws(
    () => make(daily({ models: [{ provider: 'other', model: 'small' }] })),
    /no work without the owner can use/,
  );
});

test('run.unattended_ask: what goes out asks, nobody answers, and it never goes', async (t) => {
  const sent: string[] = [];
  const outbox = fakeTool('outbox', {
    send: { effect: 'external_effect', does: () => (sent.push('sent'), words('sent')) },
  });
  const { x, make, daily } = await lab(
    t,
    [calls({ name: 'outbox', args: { op: 'send' } }), says('It did not go.')],
    { tools: [outbox] },
  );
  // The widest right that a bot has does not reach work that nobody watches.
  const wide = { kind: 'bot_permission', key: 'primary.mode', value: 'run_everything' };
  const { pendingId, diffDigest, policyVersion } = (await x.phone.change('POST', '/policy/pending', {
    items: [wide],
  })) as unknown as PolicyPendingAnswer;
  const authority = x.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await x.phone.change('POST', '/policy/confirm', { authority: authority as unknown as Json });
  make(daily({ tools: ['outbox'] }));
  x.store.tx((tx) => {
    const id = { bot: 'primary', slug: 'morning' };
    x.host.port('fire')(tx, id, { key: 'n:1', labels: NO_LABELS });
  });
  const run = () => x.rows('SELECT * FROM runs')[0];
  await until('it asks', () => run()?.['state'] === 'needs_owner').catch((e: unknown) => {
    const at = [run(), x.rows('SELECT * FROM occurrences'), x.rows('SELECT * FROM actions')];
    throw new Error(`${JSON.stringify(at)}\n${x.lines.slice(-6).join('')}`, { cause: e });
  });
  assert.deepEqual([run()?.['attended'], run()?.['mode']], [0, 'ask']);
  assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'approval' AND state = 'open'").length, 1);
  x.later(25 * HOUR);
  x.host.port('engine').notify(String(run()?.['thread_id']));
  await until('its time is over', () => run()?.['state'] !== 'needs_owner');
  await x.settled(String(run()?.['id']));
  assert.deepEqual(sent, []);
  assert.deepEqual(
    x.rows('SELECT state FROM actions').map((a) => a['state']),
    ['expired'],
  );
  assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'approval' AND state = 'open'").length, 0);
  assert.match(x.script.seen.at(-1)?.blocks.at(-1)?.body ?? '', /expired|nobody/);
  assert.equal(x.script.seen.length, 2);
});

test('budget.asks_first: a run that cannot pay its first request costs nothing and says what it needs', async (t) => {
  const { x, make, daily, fires } = await lab(t, []);
  make(daily({ budget: { perRunMicro: 1, perDayMicro: 5 } }));
  const run = await fires('n:1');
  assert.equal(run['state'], 'out_of_budget');
  assert.equal(x.script.seen.length, 0);
  const [row] = x.rows("SELECT budget_hits FROM automations WHERE slug = 'morning'");
  assert.equal(row?.['budget_hits'], 0);
  const [told] = x.rows("SELECT body FROM cards WHERE kind = 'notice' AND body LIKE '%automation_budget%'");
  const [, needs] = /Give it (0\.\d\d) dollars a run/.exec(String(told?.['body'])) ?? [];
  assert.ok(Number(needs) >= 0.05, String(told?.['body']));
});
