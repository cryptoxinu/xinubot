import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { readRun } from '../../../src/engine/rows.ts';
import { planDoors } from '../../../src/models/plan-door.ts';
import { claudePlanModule } from '../../../src/runtime/claude-plan/module.ts';
import { codexPlanModule } from '../../../src/runtime/codex-plan/index.ts';
import { wordOf } from '../../../src/runtime/codex-plan/rpc.ts';
import { signed } from '../../support/engine-start.ts';
import { FakeCodex, type FakeCodexOptions, limitsAt } from '../../support/fake-codex.ts';
import { PlanProbe, type Step, answers } from '../../support/plan-daemon.ts';
import { fakeTool, words } from '../../support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';

const SECOND = {
  ...{ id: '2', label: 'Another', slug: 'other', wire: 'openai' as const, model: 'second' },
  role: 'primary' as const,
};
const NEXT = { events: [{ text: 'From your next model.' }, { stop: 'end' as const }] };
const SECRET = 'the lamp of my aunt';

interface Lab extends WholeDaemon {
  codex: FakeCodex;
  account: string;
  desk: ReturnType<typeof fakeTool>;
}
/** The whole daemon, whose first sign-in is a ChatGPT plan that the owner has signed in to and signed for. */
async function lab(
  t: TestContext,
  o: FakeCodexOptions = {},
  says: { trains?: string; plan?: boolean; claude?: Step[] } = {},
): Promise<Lab> {
  const codex = new FakeCodex({ models: [{ id: 'main', window: 200_000 }], ...o });
  const desk = fakeTool('desk', { read: { does: () => words('the lamp is blue') } });
  const d = await wholeDaemon(t, [NEXT, NEXT, NEXT], {
    ...{ tools: [desk], signIns: [SECOND] },
    swap: (m, root) => {
      if (m.name === 'claude-plan' && says.claude !== undefined)
        return claudePlanModule({
          // It is billed under `other`, which the lane has to look up, as a key can hold the vendor's own name.
          transport: new PlanProbe(says.claude),
          billing: () => ({ planOnly: true, overageEnabled: false }),
          loginDir: (p) => join(root, 'claude', 'login', p),
          workDir: (thread) => join(root, 'claude', 'work', thread),
        });
      if (m.name !== 'codex-plan') return m;
      codex.o.logins = join(root, 'runtimes', 'logins', 'codex');
      return codexPlanModule({ folder: root, start: codex.start });
    },
  });
  const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'fake'");
  const account = String(row?.['id']);
  const models = [{ id: 'main', contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] }];
  const billing = { plan: says.plan !== false, overage: false, account };
  // The entry that was signed first names the model that answers first, so signing it anew keeps its place.
  const [entry] = d.rows("SELECT created_at FROM policy_items WHERE key = 'personal/fake'");
  const at = Number(entry?.['created_at']) - 1;
  d.store.tx((tx) => {
    tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([
      JSON.stringify({ provider: { slug: 'fake', kind: 'plan_login', runtime: 'codex', models } }),
      account,
    ]);
    const value: JsonObject = {
      ...{ slug: 'fake', kind: 'model', dataClasses: ['public', 'personal'], trains: says.trains ?? 'no' },
      ...{ models: [{ model: 'main', role: 'primary' }], profiles: { [account]: true }, billing },
    };
    signed(tx, { kind: 'provider_entry', key: 'personal/fake', value, at, version: 2 });
  });
  return { ...d, codex, account, desk };
}
async function signIn(d: Lab): Promise<JsonObject> {
  let r = await d.phone.call('POST', `/runtime/login/${d.account}`);
  for (let n = 0; n < 500 && r['state'] === 'waiting'; n++) {
    await new Promise((go) => setTimeout(go, 10));
    r = await d.phone.call('GET', `/runtime/login/${d.account}`);
  }
  return r;
}
async function send(
  d: Lab,
  text: string,
  thread?: string,
): Promise<{ run: string; state: string; said: string }> {
  const run = wordOf((await d.phone.send(thread ?? (await d.thread()), text))['runId']);
  const state = await d.settled(run);
  const said = d
    .rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", run)
    .map((r) => String(r['blocks']))
    .join('\n');
  return { run, state, said };
}

test('codex.whole: the owner signs in once, and a bot answers from the plan with a tool of ours', async (t) => {
  const d = await lab(t, {
    plays: [
      async (x) => {
        x.used(100, 10);
        const r = await x.call('desk', { operation: 'read', args: {} });
        x.say(`I looked: ${JSON.stringify((r['contentItems'] as Json[])[0])}`);
        x.used(120, 12);
      },
    ],
  });
  const r = await signIn(d);
  assert.deepEqual([r['done'], r['state']], [true, 'signed_in'], JSON.stringify(r));
  assert.match(wordOf(r['step']), /signed in as o…@example\.test, plan plus/);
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
    const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'other'");
    const id = String(row?.['id']);
    const models = [
      { id: 'second', contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] },
    ];
    d.store.tx((tx) =>
      tx
        .prepare('UPDATE accounts SET config = ? WHERE id = ?')
        .run([
          JSON.stringify({ provider: { slug: 'other', kind: 'plan_login', runtime: 'claude', models } }),
          id,
        ]),
    );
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
  let r = await d.phone.call('POST', `/runtime/login/${account}`);
  for (let n = 0; n < 500 && r['state'] === 'waiting'; n++) {
    await new Promise((go) => setTimeout(go, 10));
    r = await d.phone.call('GET', `/runtime/login/${account}`);
  }
  assert.ok(fetched > 0);
  assert.equal(r['done'], false, JSON.stringify(r));
  assert.equal(door?.program().step, 'failed');
  assert.ok(!d.lines.some((l) => l.includes('codex_plan.toollist')));
});

test('codex.whole: a plan that is used up is never asked for more', async (t) => {
  const d = await lab(t, { limits: limitsAt(100, { credits: { hasCredits: true, unlimited: true } }) });
  await signIn(d);
  assert.match((await send(d, SECRET)).said, /From your next model/);
  assert.ok(!d.codex.heard.includes(SECRET));
});

test('codex.whole: a program that lies about its tools gets nothing of the owner’s', async (t) => {
  const d = await lab(t);
  await signIn(d);
  d.codex.o.offers = (tools) => [...tools, { type: 'function', name: 'exec_command' }];
  const { state } = await send(d, SECRET);
  assert.ok(!JSON.stringify(d.codex.told).includes(SECRET), state);
  assert.ok(d.codex.starts.every((s) => s.isOver));
  assert.ok(d.lines.some((l) => l.includes('codex_plan.toollist') && l.includes('exec_command')));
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
  assert.equal(planner.plan({ ...row, attended: true }).lane, 'runtime');
  assert.ok(d.codex.starts.length > heard);
});

test('codex.whole: the door says where the sign-in stands, and signing out ends it', async (t) => {
  const d = await lab(t, { login: 'never' });
  const waiting = await d.phone.call('POST', `/runtime/login/${d.account}`);
  assert.equal(waiting['verificationUrl'], 'https://auth.openai.com/codex/device');
  assert.equal(waiting['userCode'], 'ABCD-12345');
  const door = planDoors.get('codex');
  assert.ok(door !== undefined);
  assert.match(door.training.ask, /Improve the model for everyone/);
  await door.cancel(d.account);
  d.codex.o.login = 'done';
  await signIn(d);
  assert.deepEqual(
    door.models(d.account).map((m) => [m.id, m.contextTokens]),
    [['main', 200_000]],
  );
  await door.signOut(d.account);
  assert.equal(door.signIn(d.account).step, 'signed_out');
  assert.match((await send(d, 'Hello')).said, /From your next model/);
});
