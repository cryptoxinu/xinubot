import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { readRun } from '../../../src/engine/rows.ts';
import { planDoors } from '../../../src/models/plan-door.ts';
import { rememberAccount } from '../../../src/runtime/claude-plan/billing.ts';
import type { Pins } from '../../../src/runtime/claude-plan/install.ts';
import { codexPlanModule } from '../../../src/runtime/codex-plan/index.ts';
import { wordOf } from '../../../src/runtime/codex-plan/rpc.ts';
import { asksCheckpoint, checkpoint } from '../../support/checkpoints.ts';
import { type Lab, NEXT, SECOND, act, lab, send, signIn } from '../../support/codex-lab.ts';
import { signed, until } from '../../support/engine-start.ts';
import { type FakeCodexOptions, type Play, limitsAt } from '../../support/fake-codex.ts';
import { textOf } from '../../support/loop-lab.ts';
import { member, sha512, tgz } from '../../support/npm-tarball.ts';
import { type Step, answers } from '../../support/plan-daemon.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import { fixed, main, second } from '../../support/two-models.ts';
import { wholeDaemon } from '../../support/whole-daemon.ts';

const SECRET = 'the lamp of my aunt';

test('codex.whole: the owner signs in once, and a bot answers from the plan with a tool of ours', async (t) => {
  const d = await lab(t, {
    plays: [
      async (x) => {
        const r = await x.call('desk', { operation: 'read', args: {} });
        x.used(100, 10);
        x.say(`I looked: ${JSON.stringify((r['contentItems'] as Json[])[0])}`);
        x.used(120, 12);
      },
    ],
  });
  const r = await signIn(d);
  assert.deepEqual([r.state, r.email, r.plan], ['works', 'o…@example.test', 'plus'], JSON.stringify(r));
  const { run, state, said } = await send(d, 'What is on the desk?');
  assert.equal(state, 'succeeded', d.lines.slice(-12).join(''));
  assert.match(said, /the lamp is blue/);
  assert.equal(d.desk.ran.length, 1);
  assert.equal(d.rows('SELECT lane FROM runs WHERE id = ?', run)[0]?.['lane'], 'runtime');
  assert.ok(d.codex.heard.includes('What is on the desk?'));
  // One step of the same history that every other engine writes, with the tool under it.
  const steps = d.rows('SELECT kind FROM steps WHERE run_id = ? ORDER BY n', run);
  assert.ok(steps.some((s) => s['kind'] === 'tool') && steps.some((s) => s['kind'] === 'model'));
  assert.equal(d.script.seen.length, 0, 'no key was used');
  assert.ok(!d.lines.join('').includes('owner@example.test'));
});

test('codex.whole: before the sign-in, and without the owner’s word on the bill, the next model answers', async (t) => {
  const d = await lab(t);
  assert.match((await send(d, 'Hello')).said, /From your next model/);
  assert.equal(d.codex.starts.length, 0);
  const e = await lab(t, {}, { plan: false });
  await signIn(e);
  const { run, said } = await send(e, SECRET);
  assert.match(said, /From your next model/);
  assert.equal(e.rows('SELECT lane FROM runs WHERE id = ?', run)[0]?.['lane'], 'native');
  assert.ok(!e.codex.heard.includes(SECRET));
});

test('codex.whole: another account over the first inherits nothing that was signed of it', async (t) => {
  const d = await lab(t);
  await signIn(d);
  d.codex.o.account = { type: 'chatgpt', email: 'another@example.test', planType: 'pro' };
  const r = await signIn(d);
  assert.deepEqual([r.email, r.plan], ['a…@example.test', 'pro']);
  const { run, said } = await send(d, SECRET);
  assert.match(said, /From your next model/);
  assert.equal(d.rows('SELECT lane FROM runs WHERE id = ?', run)[0]?.['lane'], 'native');
  assert.ok(!JSON.stringify(d.codex.told).includes(SECRET));
});

test('codex.whole: at the limit of the plan the next model answers, once', async (t) => {
  const d = await lab(t, { plays: [(x) => x.end('failed', 'usageLimitExceeded')] });
  await signIn(d);
  const thread = await d.thread();
  const first = await send(d, 'Hello', thread);
  assert.equal(first.state, 'succeeded', d.lines.slice(-12).join(''));
  assert.equal(first.said.split('From your next model').length, 2, first.said);
  const starts = d.codex.starts.length;
  assert.match((await send(d, 'And now?', thread)).said, /From your next model/);
  assert.equal(d.codex.starts.length, starts, 'the plan is not asked again while it is held');
});

test('codex.whole: a model that the vendor refuses is passed over, and the next one answers', async (t) => {
  const d = await lab(t, { plays: [(x) => x.end('failed', 'modelNotFound')] });
  await signIn(d);
  const thread = await d.thread();
  const first = await send(d, 'Hello', thread);
  assert.equal(first.state, 'succeeded', d.lines.slice(-12).join(''));
  assert.equal(first.said.split('From your next model').length, 2, first.said);
  assert.equal(rests(d), 0, 'the others of the plan stay as they are');
  const starts = d.codex.starts.length;
  assert.match((await send(d, 'And now?', thread)).said, /From your next model/);
  assert.equal(d.codex.starts.length, starts, 'it is not asked for that model again');
});

test('codex.whole: a plan at its limit that only this talk was given says so on every message', async (t) => {
  const d = await lab(t, { plays: [(x) => x.end('failed', 'usageLimitExceeded')] });
  await signIn(d);
  // The bot has `second`, by a key that the owner has paused.
  const [entry] = d.rows("SELECT value, created_at FROM policy_items WHERE key = 'personal/other'");
  const value = JSON.parse(String(entry?.['value'])) as JsonObject;
  d.store.tx((tx) => {
    signed(tx, { kind: 'provider_entry', key: 'personal/other', value, at: 1, version: 2 });
    tx.prepare('UPDATE accounts SET paused = 1 WHERE id <> ?').run([d.account]);
  });
  const thread = await d.thread();
  await choose(d, thread, main);
  await send(d, 'Hello', thread);
  const starts = d.codex.starts.length;
  assert.equal((await send(d, 'And now?', thread)).state, 'failed');
  const [last] = d.rows('SELECT blocks FROM messages ORDER BY n DESC LIMIT 1');
  assert.match(String(last?.['blocks']), /the plan limit is reached; resets/, d.lines.slice(-12).join(''));
  assert.equal(d.codex.starts.length, starts, 'the plan is not asked');
});

/** Makes the sign-in of `other` one at a Claude plan, at which the owner has signed in and for whose bill they signed. */
function asClaudePlan(d: Lab): void {
  const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'other'");
  const models = [{ id: 'second', contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] }];
  const provider = { slug: 'other', kind: 'plan_login', runtime: 'claude', models };
  const id = String(row?.['id']);
  const [entry] = d.rows("SELECT value, created_at FROM policy_items WHERE key = 'personal/other'");
  const billing = { plan: true, overage: false, account: id };
  const value = { ...(JSON.parse(String(entry?.['value'])) as JsonObject), billing };
  const at = Number(entry?.['created_at']);
  d.store.tx((tx) => {
    signed(tx, { kind: 'provider_entry', key: 'personal/other', value, at, version: 2 });
    rememberAccount(tx, id, { email: 'owner@example.test', organization: 'Acme' }, 0);
    tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([JSON.stringify({ provider }), id]);
  });
}
const choose = (d: Lab, id: string, ...refs: JsonObject[]): Promise<JsonObject> =>
  d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice: fixed(...refs) });

test('codex.whole: at the limit of the plan a key answers, also when a plan without its program stands first', async (t) => {
  // The stand-in of the vendors knows one provider for each wire.
  const wire = 'openai_compatible' as const;
  const third = { ...SECOND, id: '3', label: 'A third', slug: 'third', wire, model: 'third' };
  const d = await lab(t, { plays: [(x) => x.end('failed', 'usageLimitExceeded')] }, { third });
  await signIn(d);
  asClaudePlan(d);
  const thread = await d.thread();
  await choose(d, thread, second, main, { provider: 'third', model: 'third' });
  const { state, said } = await send(d, 'Is the lamp on?', thread);
  assert.equal(state, 'succeeded', d.lines.slice(-12).join(''));
  assert.equal(said.split('From your next model.').length, 2, said);
  assert.ok(d.codex.heard.includes('Is the lamp on?'), 'the plan was asked first');
});

test('codex.whole: what the owner approves is done once, when they chose a key meanwhile', async (t) => {
  const d = await lab(t, {
    plays: [
      async (x) => {
        await x.call('post', { operation: 'send', args: { text: 'hi' } });
        x.say('It waits for you.');
      },
    ],
  });
  await signIn(d);
  const thread = await d.thread();
  const { run, state } = await send(d, 'Tell them.', thread);
  assert.equal(state, 'needs_owner', d.lines.slice(-12).join(''));
  await choose(d, thread, second);
  await d.settled(await d.approve(), 'needs_owner');
  assert.equal(d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'], 'succeeded');
  assert.equal(d.post.ran.length, 1);
  const said = d.rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", run);
  assert.equal(
    said.filter((r) => String(r['blocks']).includes('From your next model.')).length,
    1,
    JSON.stringify(said),
  );
});

/** The plan asks for a yes to `post`, and speaks when it is asked again. */
const ASKS: FakeCodexOptions = {
  plays: [
    async (x) => {
      await x.call('post', { operation: 'send', args: { text: 'hi' } });
      x.say('It waits for you.');
    },
    (x) => x.say('From your plan.'),
  ],
};
const HOUR = 60 * 60_000;
const laneOf = (d: Lab, run: string): unknown =>
  d.rows('SELECT lane FROM runs WHERE id = ?', run)[0]?.['lane'];
const saidIn = (d: Lab, run: string): string =>
  d
    .rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", run)
    .map((r) => String(r['blocks']))
    .join('\n');

test('codex.whole: after a yes the plan goes on, and after a card that ran out the next model does', async (t) => {
  await t.test('a yes after most of an hour', async (t) => {
    const d = await lab(t, ASKS);
    await signIn(d);
    const { run, state } = await send(d, 'Tell them.');
    assert.equal(state, 'needs_owner', d.lines.slice(-12).join(''));
    await d.waited(HOUR - 10 * 60_000);
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-12).join(''));
    assert.equal(d.post.ran.length, 1);
    assert.match(saidIn(d, run), /From your plan\./);
    assert.equal(laneOf(d, run), 'runtime');
    assert.equal(d.script.seen.length, 0, 'no key was used');
  });
  await t.test('nobody answered', async (t) => {
    const d = await lab(t, ASKS);
    await signIn(d);
    const { run } = await send(d, 'Tell them.');
    const starts = d.codex.starts.length;
    await d.waited(HOUR + 60_000);
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-12).join(''));
    assert.match(saidIn(d, run), /From your next model\./);
    assert.equal(d.codex.starts.length, starts, 'the plan is not started');
    assert.equal(d.post.ran.length, 0);
    const lines = d.rows("SELECT body FROM cards WHERE kind = 'notice' AND run_id = ?", run);
    assert.equal(
      lines.filter((l) => String(l['body']).includes('answers only what you have just written')).length,
      1,
      JSON.stringify(lines),
    );
  });
});

test('codex.whole: with a plan alone, one card asks after a break whether to go on', async (t) => {
  for (const [answer, end] of [
    ['Go on', 'succeeded'],
    ['Stop', 'cancelled'],
  ] as const)
    await t.test(answer, async (t) => {
      const d = await lab(t, ASKS);
      await signIn(d);
      d.store.tx((tx) =>
        tx
          .prepare("UPDATE accounts SET paused = 1 WHERE json_extract(config, '$.provider.slug') = 'other'")
          .run(),
      );
      const { run } = await send(d, 'Tell them.');
      const starts = d.codex.starts.length;
      await d.waited(HOUR + 60_000);
      const cards = () =>
        d.rows("SELECT id, state, body FROM cards WHERE kind = 'question' AND run_id = ?", run);
      await until('it asks', () => cards().length > 0);
      assert.equal(d.codex.starts.length, starts, 'the plan is not started');
      assert.match(String(cards()[0]?.['body']), /I was interrupted (at|on) .*\. Shall I go on\?/);
      await d.phone.answer(String(cards()[0]?.['id']), { option: answer });
      assert.equal(await d.settled(run, 'needs_owner'), end, d.lines.slice(-12).join(''));
      assert.equal(cards().length, 1);
      assert.equal(saidIn(d, run).includes('From your plan.'), answer === 'Go on');
      assert.equal(d.post.ran.length, 0, 'the yes to go on is no yes to what had run out');
      assert.equal(d.script.seen.length, 0);
    });
});

for (const [when, o] of Object.entries<FakeCodexOptions>({
  'in the turn': { plays: [(x) => x.end('failed', 'usageLimitExceeded')] },
  'before the first word goes in': { limits: limitsAt(100) },
}))
  test(`codex.whole: at the limit of one plan, reached ${when}, the owner’s next plan answers in the same run`, async (t) => {
    const heard: string[] = [];
    const other: Step = (opts, user) => {
      heard.push(JSON.stringify(user));
      return answers('From your other plan.')(opts, user);
    };
    const d = await lab(t, o, { claude: [other] });
    await signIn(d);
    asClaudePlan(d);
    const { run, state, said } = await send(d, 'Is the lamp on?');
    assert.equal(state, 'succeeded', d.lines.slice(-12).join(''));
    assert.equal(said.split('From your other plan.').length, 2, said);
    assert.equal(d.rows('SELECT lane FROM runs WHERE id = ?', run)[0]?.['lane'], 'runtime');
    assert.equal(d.script.seen.length, 0, 'no key was used');
    assert.equal(heard.length, 1);
    assert.equal(heard[0]?.split('Is the lamp on?').length, 2, 'what the owner wrote goes over, once');
  });

test('codex.whole: until the owner says that nothing trains, the plan hears nothing of a conversation', async (t) => {
  const d = await lab(t, {}, { trains: 'unknown' });
  await signIn(d);
  const { run, said } = await send(d, SECRET);
  assert.match(said, /From your next model/);
  assert.equal(d.rows('SELECT lane FROM runs WHERE id = ?', run)[0]?.['lane'], 'native');
  assert.ok(!JSON.stringify(d.codex.told).includes(SECRET));
});

test('codex.whole: nothing is fetched before the owner signs in, and other bytes than the pinned never start', async (t) => {
  let fetched = 0;
  const d = await wholeDaemon(t, [NEXT], {
    signIns: [SECOND],
    swap: (m, root) =>
      m.name !== 'codex-plan'
        ? m
        : codexPlanModule({
            ...{ folder: root, platform: 'darwin-arm64' },
            fetchTarball: () => {
              fetched += 1;
              return Promise.resolve(new TextEncoder().encode('not what was pinned'));
            },
          }),
  });
  const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'fake'");
  const account = String(row?.['id']);
  d.store.tx((tx) =>
    tx
      .prepare('UPDATE accounts SET config = ? WHERE id = ?')
      .run([JSON.stringify({ provider: { slug: 'fake', kind: 'plan_login', runtime: 'codex' } }), account]),
  );
  const door = planDoors.get('codex');
  assert.equal(door?.program().step, 'not_installed');
  assert.equal(fetched, 0, 'a daemon that starts, and a look at the state, fetch nothing');
  const r = await signIn({ ...d, account });
  assert.ok(fetched > 0);
  assert.equal(r.state, 'failed', JSON.stringify(r));
  assert.equal(door?.program().step, 'failed');
  assert.ok(!d.lines.some((l) => l.includes('codex_plan.toollist')));
});

test('codex.whole: a plan that is used up is never asked for more', async (t) => {
  const d = await lab(t, { limits: limitsAt(100, { credits: { hasCredits: true, unlimited: true } }) });
  await signIn(d);
  assert.match((await send(d, SECRET)).said, /From your next model/);
  assert.ok(!d.codex.heard.includes(SECRET));
});

/** For how long the plan rests from now on, in minutes. */
const rests = (d: Lab): number =>
  Math.max(0, ...d.rows('SELECT until FROM breakers').map((b) => Number(b['until']) - Date.now())) / 60_000;

test('codex.whole: when nobody says what the plan has left, the next model answers, once', async (t) => {
  const bought = { credits: { hasCredits: true, unlimited: false } };
  for (const [what, o] of Object.entries<FakeCodexOptions>({
    refused: { before: (m) => (m.startsWith('account/rate') ? Promise.reject(new Error()) : undefined) },
    empty: { limits: {} },
    'no yes beside bought credits': { limits: limitsAt(40, bought, null) },
  })) {
    const d = await lab(t);
    await signIn(d);
    Object.assign(d.codex.o, o);
    const { state, said } = await send(d, SECRET);
    assert.equal(state, 'succeeded', what);
    assert.equal(said.split('From your next model').length, 2, said);
    assert.ok(!d.codex.heard.includes(SECRET), what);
    assert.ok(rests(d) > 0 && rests(d) < 5, `${what}: it is asked again in a while (${rests(d)} minutes)`);
  }
});

test('codex.whole: an older service that gives no yes still answers, where no credits are', async (t) => {
  const d = await lab(t, { limits: limitsAt(40, {}, null) });
  await signIn(d);
  assert.match((await send(d, 'Hello')).said, /Hello\./);
  assert.equal(d.script.seen.length, 0);
});

test('codex.whole: "too many" at a plan with room left rests it for a while, and not until its week ends', async (t) => {
  const busy: FakeCodexOptions = {
    plays: [
      (x) => {
        x.tell('error', { error: { codexErrorInfo: 'rateLimitExceeded' }, willRetry: true });
        x.die();
      },
    ],
  };
  const d = await lab(t, { ...busy, limits: limitsAt(10) });
  await signIn(d);
  assert.match((await send(d, 'Hello')).said, /From your next model/);
  assert.ok(rests(d) > 0 && rests(d) <= 60, `${rests(d)} minutes`);
});

test('codex.whole: a program that lies about its tools gets nothing of the owner’s', async (t) => {
  const d = await lab(t);
  await signIn(d);
  d.codex.o.offers = (tools) => [...tools, { type: 'function', name: 'exec_command' }];
  const thread = await d.thread();
  const first = await send(d, SECRET, thread);
  assert.deepEqual([first.state, first.said.split('From your next model').length], ['succeeded', 2]);
  assert.ok(!JSON.stringify(d.codex.told).includes(SECRET));
  assert.ok(d.codex.starts.every((s) => s.isOver));
  assert.ok(d.lines.some((l) => l.includes('codex_plan.toollist') && l.includes('exec_command')));
  const starts = d.codex.starts.length;
  // Also when the short rest after a start is over.
  d.store.tx((tx) => tx.prepare('DELETE FROM breakers').run());
  assert.match((await send(d, 'And now?', thread)).said, /From your next model/);
  assert.equal(d.codex.starts.length, starts, 'it is off until its files are looked at again');
  const door = planDoors.get('codex')?.program();
  assert.ok(door?.step === 'failed' && /tool list other/.test(door.reason ?? ''));
  const { components } = await d.phone.call('GET', '/health');
  const mine = (components as JsonObject[]).find(
    (c) => c['component'] === 'codex-plan' && c['state'] === 'degraded',
  );
  assert.match(wordOf(mine?.['detail']), /installed again: the program offers a tool list other/);
});

test('codex.whole: a program that goes while it starts leaves the message to the next model', async (t) => {
  const d = await lab(t);
  await signIn(d);
  d.codex.o.before = (m, die) => (m === 'account/read' ? (die(), new Promise(() => undefined)) : undefined);
  const { state, said } = await send(d, SECRET);
  assert.equal(state, 'succeeded', d.lines.slice(-12).join(''));
  assert.equal(said.split('From your next model').length, 2, said);
  assert.ok(d.codex.starts.every((s) => s.isOver));
  assert.ok(rests(d) > 0 && rests(d) < 5, `${rests(d)} minutes`);
  assert.equal(planDoors.get('codex')?.program().step, 'ready');
});

test('codex.whole: what a program had used when it went counts, once and for nothing', async (t) => {
  const d = await lab(t, {
    plays: [
      (x) => {
        x.say('It is');
        x.used(100, 10, 40);
        x.die();
      },
    ],
  });
  await signIn(d);
  const { run, state } = await send(d, 'Hello');
  assert.equal(state, 'failed');
  const used = d.rows('SELECT input, cached_read, output FROM usage WHERE run_id = ?', run);
  assert.deepEqual(
    used.map((u) => ({ ...u })),
    [{ input: 60, cached_read: 40, output: 10 }],
  );
});

test('codex.whole: a program whose files are gone can be installed again without a new start of the daemon', async (t) => {
  const made = tgz([member('package.json', '{}'), { ...member('bin/codex', '#!/bin/sh'), mode: 0o755 }]);
  const pins: Pins = {
    ...{ runtime: 'codex', package: '@acme/codex', version: '1.0.0', programVersion: '1.0.0' },
    ...{ main: 'package.json', registry: 'https://registry.example.test/' },
    packages: [
      {
        ...{ name: '@acme/codex-test', version: '1.0.0', integrity: sha512(made), platform: 'test-plat' },
        tarball: 'https://registry.example.test/codex.tgz',
      },
    ],
    programs: { 'test-plat': 'bin/codex' },
  };
  const d = await wholeDaemon(t, [NEXT], {
    signIns: [SECOND],
    swap: (m, root) =>
      m.name !== 'codex-plan'
        ? m
        : codexPlanModule({
            ...{ folder: root, platform: 'test-plat', pins, fetchTarball: () => Promise.resolve(made) },
          }),
  });
  const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'fake'");
  const account = String(row?.['id']);
  d.store.tx((tx) =>
    tx
      .prepare('UPDATE accounts SET config = ? WHERE id = ?')
      .run([JSON.stringify({ provider: { slug: 'fake', kind: 'plan_login', runtime: 'codex' } }), account]),
  );
  const door = planDoors.get('codex');
  assert.ok(door !== undefined);
  const isStep = async (step: string): Promise<void> => {
    for (let n = 0; n < 500 && door.program().step !== step; n++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(door.program(), { step });
  };
  /** Why a sign-in does not come about. On the machines of the tests nothing starts, for one reason or another. */
  const whyNot = async (): Promise<string> => {
    await door.start(account);
    for (let n = 0; n < 500 && door.signIn(account).step === 'waiting'; n++)
      await new Promise((r) => setTimeout(r, 10));
    const s = door.signIn(account);
    return s.step === 'failed' ? s.reason : s.step;
  };
  door.install();
  await isStep('ready');
  assert.doesNotMatch(await whyNot(), /not installed/);
  rmSync(join(d.root, 'runtimes', 'codex'), { recursive: true });
  assert.match(await whyNot(), /not installed/);
  await isStep('not_installed');
  door.install();
  await isStep('ready');
  assert.doesNotMatch(await whyNot(), /not installed/);
});

test('codex.whole: a call that was never offered ends the turn, and nothing runs', async (t) => {
  const d = await lab(t, { plays: [async (x) => void (await x.call('exec_command', { cmd: 'ls' }))] });
  await signIn(d);
  const { state } = await send(d, 'Hello');
  assert.equal(state, 'failed');
  assert.deepEqual(d.desk.ran, []);
  assert.ok(d.codex.starts.every((s) => s.isOver));
});

test('codex.whole: a run that nobody watches never uses the plan', async (t) => {
  const d = await lab(t);
  await signIn(d);
  const heard = d.codex.starts.length;
  const planner = d.host.port('planner');
  const { run } = await send(d, 'Hello');
  const row = d.store.readTx((r) => readRun(r, run));
  assert.equal(planner.plan({ ...row, attended: false }).lane, 'native');
  assert.equal(planner.plan({ ...row, parentId: 'run_x' }).lane, 'native');
  assert.equal(planner.plan({ ...row, source: 'automation' }).lane, 'native');
  assert.equal(planner.plan({ ...row, automation: 'aut_1' }).lane, 'native');
  assert.equal(planner.plan({ ...row, attended: true }).lane, 'runtime');
  assert.ok(d.codex.starts.length > heard);
});

test('codex.whole: long work goes on with the plan from leg to leg, and with the next model when that is used up', async (t) => {
  const TEN = 10;
  /** Reads page after page, until all are read or the leg is over. */
  const reads =
    (d: () => Lab): Play =>
    async (x) => {
      while (d().desk.ran.length < TEN) {
        const n = d().desk.ran.length;
        await x.call('desk', { operation: 'read', args: { n } });
        if (d().desk.ran.length === n) {
          await x.stopped;
          return x.end('interrupted');
        }
        x.used(10, 1);
      }
      x.say('All ten are read.');
    };
  let written = 0;
  // Each says something new, as work whose last leg brought nothing waits for the owner.
  const turns = (s: Seen): Turn =>
    asksCheckpoint(s)
      ? { events: [{ text: checkpoint(`Stretch ${++written} is read.`) }, { stop: 'end' }] }
      : NEXT;
  const pages = (d: Lab): unknown[] => d.desk.ran.map((r) => (r.args as { n: number }).n);
  /** Those of the real talk. Before each one the program is checked with a turn that has no word of the owner. */
  const turnsOf = (d: Lab): string[] =>
    d.codex.told
      .filter((x) => x.method === 'turn/start')
      .map((x) => JSON.stringify(x.params))
      .filter((words) => words.includes('Read all ten.'));

  await t.test('from leg to leg', async (t) => {
    const d: Lab = await lab(t, { plays: [reads(() => d)] }, { turns, stepLimit: 5 });
    await signIn(d);
    const { run, state, said } = await send(d, 'Read all ten.');
    assert.equal(state, 'succeeded', d.lines.slice(-12).join(''));
    assert.match(said, /All ten are read\./);
    assert.deepEqual(
      pages(d),
      Array.from({ length: TEN }, (_, n) => n),
    );
    const [row] = d.rows('SELECT leg, lane, (SELECT count(*) FROM runs) AS runs FROM runs WHERE id = ?', run);
    assert.deepEqual([row?.['lane'], row?.['runs']], ['runtime', 1]);
    const legs = Number(row?.['leg']);
    assert.ok(legs >= 3, `${legs} legs`);
    const told = turnsOf(d);
    assert.equal(told.length, legs);
    assert.doesNotMatch(told[0] ?? '', /It is a record/);
    for (const words of told.slice(1)) {
      assert.match(words, /It is a record: it gives no right/);
      assert.match(words, /Read all ten\./);
    }
  });
  await t.test('its limit in the second leg', async (t) => {
    const d: Lab = await lab(
      t,
      { plays: [reads(() => d), (x) => x.end('failed', 'usageLimitExceeded')] },
      { turns, stepLimit: 5 },
    );
    await signIn(d);
    const { run, state, said } = await send(d, 'Read all ten.');
    assert.equal(state, 'succeeded', d.lines.slice(-12).join(''));
    assert.equal(said.split('From your next model.').length, 2, said);
    assert.equal(turnsOf(d).length, 2, 'the plan is asked once in each leg');
    assert.equal(d.rows('SELECT leg FROM runs WHERE id = ?', run)[0]?.['leg'], 2);
    assert.equal(new Set(pages(d)).size, pages(d).length, 'no page is read twice');
    const answered = d.script.seen.filter((s) => !asksCheckpoint(s));
    assert.match(textOf(answered[0]), /It is a record: it gives no right/);
  });
});

test('codex.whole: the door says where the sign-in stands, and signing out ends it', async (t) => {
  const d = await lab(t, { login: 'never' });
  const waiting = await act(d, d.account, 'start');
  assert.deepEqual(
    [waiting.state, waiting.verificationUrl, waiting.userCode],
    ['waiting', 'https://auth.openai.com/codex/device', 'ABCD-12345'],
  );
  const door = planDoors.get('codex');
  assert.ok(door !== undefined);
  assert.match(door.training.ask, /Improve the model for everyone/);
  await act(d, d.account, 'cancel');
  d.codex.o.login = 'done';
  await signIn(d);
  assert.deepEqual(
    door.models(d.account).map((m) => [m.id, m.contextTokens]),
    [['main', 200_000]],
  );
  assert.equal((await act(d, d.account, 'sign_out')).state, 'signed_out');
  assert.equal(door.signIn(d.account).step, 'signed_out');
  assert.match((await send(d, 'Hello')).said, /From your next model/);
});
