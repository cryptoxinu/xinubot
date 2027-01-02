/**
 * The owner's Google plan through the whole daemon (R-714): the sign-in in the picker's sheet, an answer with a tool of
 * ours, and every way in which the plan can fail to answer, each of which leaves the message to the owner's next model.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { rowOf } from '../../../src/connections/rows.ts';
import { signInSource } from '../../../src/model-control/sign-in-source.ts';
import { Finds } from '../../../src/finders/book.ts';
import { judgeBy } from '../../../src/finders/judge.ts';
import { callParts } from '../../../src/tasks/teach/call-parts.ts';
import { keptRows } from '../../../src/runtime/plan-kept.ts';
import type { JsonObject, ModelLeavesAnswer } from '@xinu/proto';
import { writeOrigin } from '../../../src/engine/origin.ts';
import { readRun } from '../../../src/engine/rows.ts';
import { idMaker } from '../../../src/ids.ts';
import { NOT_HERE } from '../../../src/installation/payer.ts';
import { planDoors } from '../../../src/models/plan-door.ts';
import { ANTIGRAVITY_PINS, antigravityPlanModule } from '../../../src/runtime/antigravity-plan/index.ts';
import { ANTIGRAVITY } from '../../../src/runtime/antigravity-plan/open.ts';
import { LEFT } from '../../../src/runtime/antigravity-plan/settings.ts';
import { wordOf } from '../../../src/runtime/codex-plan/rpc.ts';
import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import { contextPolicy } from '../../../src/runtime/provider-check.ts';
import { NONE } from '../../../src/tools/labels.ts';
import { type Lab, MODEL, PLAN_SAID, lab, signIn, stateOf } from '../../support/antigravity-lab.ts';
import { automationApp } from '../../support/automation-app.ts';
import { WHY, automation } from '../../support/automations.ts';
import { NEXT, SECOND, act, send } from '../../support/codex-lab.ts';
import { signed, until } from '../../support/engine-start.ts';
import { type FakeOptions, GOOD_CODE, PAGE, type Play, hanging } from '../../support/fake-antigravity.ts';
import { waitsForModel } from '../../support/model-away.ts';
import { accountId } from '../../support/sign-in.ts';
import { doors } from '../../support/three-models.ts';
import { wholeDaemon } from '../../support/whole-daemon.ts';

const SECRET = 'the lamp of my aunt';
const NEXT_SAID = 'From your next model';
const LIMIT = 'model request failed: Error 429, Message: no more, Status: RESOURCE_EXHAUSTED, Details: []';
const NOBODY = 'model request failed: Error 401, Message: no, Status: UNAUTHENTICATED, Details: []';

const why = (d: Lab): string => d.lines.slice(-12).join('');
const heard = (d: Lab, words: string): boolean => d.google.heard.some((h) => h.includes(words));
const talks = (d: Lab): number => d.google.purposes.filter((p) => p === 'talk').length;
const laneOf = (d: Lab, run: string): unknown =>
  d.rows('SELECT lane FROM runs WHERE id = ?', run)[0]?.['lane'];
/** Signed in, with a plan that behaves so. */
async function ready(t: TestContext, o: FakeOptions = {}): Promise<Lab> {
  const d = await lab(t, o);
  const s = await signIn(d);
  assert.equal(s.state, 'works', JSON.stringify(s) + why(d));
  return d;
}
/** The plan answers: without that, a test in which the next model answers would prove nothing. */
async function answeredByPlan(d: Lab): Promise<void> {
  const { run, said } = await send(d, 'Are you there?');
  assert.ok(said.includes(PLAN_SAID), said + why(d));
  assert.equal(laneOf(d, run), 'runtime');
}
/** The next model has answered, once, and what the owner wrote was not lost. */
function answeredByNext(d: Lab, x: Awaited<ReturnType<typeof send>>): void {
  assert.equal(x.state, 'succeeded', why(d));
  assert.equal(x.said.split(NEXT_SAID).length, 2, x.said);
}

test('antigravity.whole: the owner signs in by the page of Google, and a bot answers from the plan with a tool of ours', async (t) => {
  const d = await lab(t, {
    plays: [
      async (a) => {
        const r = await a.call('desk', { operation: 'read', args: {} });
        a.use(100, 10);
        a.answer(`I looked: ${JSON.stringify(r?.['content'])}`);
      },
    ],
  });
  await act(d, d.account, 'start');
  const waiting = await stateOf(d);
  assert.deepEqual([waiting.state, waiting.verificationUrl, waiting.takesCode], ['waiting', PAGE, true]);
  await act(d, d.account, 'cancel');
  assert.equal((await signIn(d)).state, 'works', why(d));
  const { run, state, said } = await send(d, 'What is on the desk?');
  assert.equal(state, 'succeeded', why(d));
  assert.match(said, /the lamp is blue/);
  assert.equal(d.desk.ran.length, 1);
  assert.equal(laneOf(d, run), 'runtime');
  assert.ok(heard(d, 'What is on the desk?'));
  assert.deepEqual(d.google.models, [`${MODEL}-high`], 'the program has a name for each level');
  assert.equal(d.script.seen.length, 0, 'no key was used');
  assert.ok(!d.lines.join('').includes(GOOD_CODE), 'the code stands in no log');
  const held = JSON.stringify(d.rows('SELECT * FROM meta'));
  assert.ok(!held.includes(GOOD_CODE), 'and in no row');
});

test('antigravity.whole: the picker offers the models that the program lists, and none of another maker', async (t) => {
  const d = await ready(t);
  assert.deepEqual(
    planDoors
      .get('antigravity')
      ?.models(d.account)
      .map((m) => m.id),
    [MODEL],
  );
  const s = await stateOf(d);
  assert.equal(s.paid, 'plan');
  assert.match(s.trainingAsk ?? '', /Enable Telemetry/);
  const google = (await doors(d)).signIns.find((x) => x.id === d.account);
  assert.equal(google?.vendor, 'google', JSON.stringify(google));
});

test('antigravity.one_plan: no second plan of Google is made, and one that is there is never asked in place of the first', async (t) => {
  const d = await ready(t);
  await answeredByPlan(d);
  const another = () => d.phone.change('POST', '/models/doors/antigravity-plan', { label: 'My second plan' });
  const plans = (): number =>
    d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.runtime') = 'antigravity'").length;
  const paused = (is: number): void =>
    d.store.tx((tx) => void tx.prepare('UPDATE accounts SET paused = ? WHERE id = ?').run([is, d.account]));
  await assert.rejects(another(), { code: 'conflict' });
  paused(1);
  await assert.rejects(another(), { code: 'conflict' }, 'one that is paused is a plan all the same');
  assert.equal(plans(), 1);
  const group = (await doors(d)).accounts?.groups.find((g) => g.accounts.includes(d.account));
  assert.deepEqual([group?.maySwitch, group?.door], [false, undefined]);

  // A file of settings or a restore can bring one all the same, and somebody is signed in to it.
  const second = accountId('4');
  const models = [{ id: MODEL, contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] }];
  const [entry] = d.rows("SELECT created_at FROM policy_items WHERE key = 'personal/fake'");
  const value: JsonObject = {
    ...{ slug: 'google-two', kind: 'model', dataClasses: ['public', 'personal'], trains: 'no' },
    ...{ models: [{ model: MODEL, role: 'primary' }], profiles: { [second]: true } },
    billing: { plan: true, overage: false, account: second },
  };
  d.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'provider', 'My second plan', 'ok', 0, 1, 1, 1, ?, 1)`,
    ).run([
      second,
      JSON.stringify({
        provider: { slug: 'google-two', kind: 'plan_login', runtime: 'antigravity', models },
      }),
    ]);
    const at = Number(entry?.['created_at']) + 1;
    signed(tx, { kind: 'provider_entry', key: 'personal/google-two', value, at, version: 2 });
  });
  await signIn({ ...d, account: second });
  assert.equal(planDoors.get('antigravity')?.signIn(second).step, 'signed_in', why(d));
  const [mine, other] = [
    { provider: 'fake', model: MODEL, profile: d.account },
    { provider: 'google-two', model: MODEL, profile: second },
  ];
  const seen = (...chain: (typeof mine)[]): string[] =>
    d.host
      .port('modelControl')
      .choices(chain, contextPolicy(NONE, 'personal'))
      .map((c) => c.skipped?.why ?? 'open');
  assert.deepEqual(seen(mine, other), ['paused', 'policy']);
  assert.deepEqual(seen(other), ['policy'], 'nor when it is asked for by itself');
  const before = talks(d);
  answeredByNext(d, await send(d, 'And now?'));
  assert.equal(talks(d), before, 'no plan of Google was asked');
  paused(0);
  assert.deepEqual(seen(mine, other), ['open', 'policy']);

  // Nothing else stood in its way: it is the one plan once the owner has taken the first one away.
  await d.phone.change('DELETE', `/models/sign-ins/${d.account}`, {});
  await until('the first one is gone', () => seen(other)[0] === 'open');
});

/** A build in which the switch is off, for the module and for what Health shows of it. */
const isOff = (t: TestContext): void => {
  ANTIGRAVITY.open = false;
  t.after(() => (ANTIGRAVITY.open = true));
};

test('antigravity.whole: while the switch is off there is no such door, and nothing is fetched or started', async (t) => {
  isOff(t);
  let fetched = 0;
  const d = await wholeDaemon(t, [NEXT], {
    signIns: [SECOND],
    swap: (m, root) =>
      m.name !== 'antigravity-plan'
        ? m
        : antigravityPlanModule({
            ...{ folder: root, platform: 'darwin-arm64' },
            fetchTarball: () => {
              fetched += 1;
              return Promise.resolve(new Uint8Array());
            },
          }),
  });
  assert.equal(planDoors.get('antigravity'), undefined);
  const health = await d.phone.call('GET', '/health');
  assert.ok(!JSON.stringify(health).includes('"component":"antigravity-plan"'));
  assert.ok(!JSON.stringify(await doors(d)).includes('antigravity'));
  assert.equal(fetched, 0);
});

test('antigravity.whole: Forget with the switch off removes the login, its models and its leaves', async (t) => {
  isOff(t);
  const d = await wholeDaemon(t, [NEXT], { signIns: [SECOND] });
  assert.equal(planDoors.get('antigravity'), undefined);
  const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'fake'");
  assert.ok(row);
  const id = String(row['id']);
  const folder = join(d.root, 'runtimes', 'logins', 'antigravity', id);
  mkdirSync(folder, { recursive: true });
  const kept = keptRows('antigravity_plan:');
  const account = d.store.tx((tx) => {
    const provider = { slug: 'fake', kind: 'plan_login', runtime: 'antigravity' };
    tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([JSON.stringify({ provider }), id]);
    kept.write(tx, id, { models: [], at: 1 }, 1);
    return rowOf(tx, id);
  });
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    account: id,
    work: 'all',
    turnsPerDay: 3,
  });
  const source = signInSource({ store: () => d.store, helper: () => assert.fail('no vendor call') });
  const descriptor = await source.get(account);
  assert.ok(typeof descriptor?.forget === 'function');
  await descriptor.forget(account);
  assert.ok(!existsSync(folder));
  assert.equal(
    d.store.readTx((r) => kept.read(r, id)),
    null,
  );
  assert.equal(d.rows('SELECT id FROM plan_leaves WHERE account_id = ? AND ended_at IS NULL', id).length, 0);
});

async function beforeInstall(t: TestContext, hosted: boolean) {
  let fetched = 0;
  const d = await wholeDaemon(t, [NEXT], {
    ...(hosted ? { hosted: { operatorName: 'Operator' } } : {}),
    signIns: [SECOND],
    swap: (m, root) =>
      m.name !== 'antigravity-plan'
        ? m
        : antigravityPlanModule({
            ...{ folder: root, platform: 'darwin-arm64', isOpen: true },
            fetchTarball: () => {
              fetched += 1;
              return Promise.resolve(new TextEncoder().encode('not what was pinned'));
            },
          }),
  });
  const [row] = d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.slug') = 'fake'");
  assert.ok(row);
  const account = String(row['id']);
  const provider = { slug: 'fake', kind: 'plan_login', runtime: 'antigravity' };
  d.store.tx((tx) =>
    tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([JSON.stringify({ provider }), account]),
  );
  return { d, account, fetched: () => fetched };
}

test('antigravity.whole: a Google plan brought to a hosted installation stays unavailable', async (t) => {
  const { d, account, fetched } = await beforeInstall(t, true);
  assert.ok(planDoors.get('antigravity'));
  assert.ok(!(await doors(d)).doors.some((door) => door.id === 'antigravity-plan'));
  await assert.rejects(act(d, account, 'start'), { code: 'unsupported', message: new RegExp(NOT_HERE) });
  await assert.rejects(
    d.phone.change('PUT', '/models/leaves', {
      authority: d.phone.own({
        kind: 'plan_leave',
        account,
        work: { kind: 'all' },
        turnsPerDay: 3,
      }) as unknown as JsonObject,
    }),
  );
  assert.equal(fetched(), 0);
});

test('antigravity.whole: nothing is fetched before the owner signs in, and other bytes than the pinned never start', async (t) => {
  const { d, account, fetched } = await beforeInstall(t, false);
  const door = planDoors.get('antigravity');
  assert.equal(door?.program().step, 'not_installed');
  assert.equal(fetched(), 0);
  await act(d, account, 'start');
  await until('it is known how it went', () => door.signIn(account).step === 'failed');
  assert.ok(fetched() > 0);
  assert.equal(door.program().step, 'failed');
});

test('antigravity.whole: a code that Google does not take, and a page that is not Google’s, sign nobody in', async (t) => {
  const d = await lab(t);
  const wrong = await signIn(d, '4/0-another-code');
  assert.equal(wrong.state, 'failed');
  assert.match(wrong.text, /did not take the code/);
  answeredByNext(d, await send(d, SECRET));
  assert.ok(!heard(d, SECRET));
  assert.equal((await signIn(d)).state, 'works', 'the next try counts');

  const e = await lab(t, { page: 'https://accounts.google.com.example.test/o/oauth2/auth' });
  await act(e, e.account, 'start');
  await until(
    'it is known how it went',
    () => planDoors.get('antigravity')?.signIn(e.account).step === 'failed',
  );
  const s = await stateOf(e);
  assert.equal(s.verificationUrl, undefined);
  assert.match(s.text, /not Google’s/);
});

test('antigravity.whole: before the sign-in, and without the owner’s word, the plan hears nothing', async (t) => {
  const d = await lab(t);
  answeredByNext(d, await send(d, SECRET));
  assert.equal(d.google.starts, 0);
  for (const says of [{ plan: false }, { trains: 'unknown' }]) {
    const e = await lab(t, {}, says);
    await signIn(e);
    const x = await send(e, SECRET);
    answeredByNext(e, x);
    assert.equal(laneOf(e, x.run), 'native', JSON.stringify(says));
    assert.ok(!heard(e, SECRET), JSON.stringify(says));
  }
});

test('antigravity.whole: whoever signs in next inherits nothing that was signed before', async (t) => {
  const d = await ready(t);
  await answeredByPlan(d);
  assert.equal((await signIn(d)).state, 'works', why(d));
  answeredByNext(d, await send(d, SECRET));
  assert.ok(!heard(d, SECRET));
});

/** Each of these ends a turn of the plan in which the owner has seen nothing yet. */
const SILENT: Readonly<Record<string, FakeOptions>> = {
  'its limit': { plays: [(a) => a.end('ERROR', LIMIT)] },
  'a sign-in that is over': { plays: [(a) => a.end('ERROR', NOBODY)] },
  'a vendor without room': { plays: [(a) => a.end('ERROR', 'Error 503, Message: busy')] },
  'an error without a reason': { plays: [(a) => a.end('ERROR', 'something')] },
  'an answer with nothing in it': { plays: [(a) => a.end('SUCCESS')] },
  'a program that goes': { plays: [hanging((a) => a.die())] },
  'a program that is of another kind now': { init: { agent: 'default' } },
  'a tool that is not ours in its list': { extra: ['run_command'] },
};
for (const [what, o] of Object.entries(SILENT))
  test(`antigravity.whole: after ${what} the next model answers in the same run, once`, async (t) => {
    const d = await ready(t, o);
    const thread = await d.thread();
    answeredByNext(d, await send(d, SECRET, thread));
    const n = talks(d);
    assert.ok(n > 0, 'the plan was asked first');
    answeredByNext(d, await send(d, 'And now?', thread));
    assert.equal(talks(d), n, 'the plan rests, and is not asked again at once');
    assert.equal(d.rows('SELECT count(*) AS n FROM runs')[0]?.['n'], 2);
  });

test('antigravity.whole: a lost sign-in shows one card, and the picker says so', async (t) => {
  const d = await ready(t, { plays: [(a) => a.end('ERROR', NOBODY)] });
  answeredByNext(d, await send(d, 'Hello'));
  assert.equal((await stateOf(d)).state, 'lost');
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'sign_in' AND state = 'open'").length, 1);
});

const saidIn = (d: Lab, run: string): string =>
  d
    .rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", run)
    .map((r) => String(r['blocks']))
    .join('\n');

test('antigravity.whole: a program that hangs, or that keeps its limit to itself, does not keep the message', async (t) => {
  const MINUTE = 60_000;
  const cases: [string, FakeOptions, number][] = [
    ['it says nothing', { plays: [hanging(() => undefined)] }, 4 * MINUTE],
    ['it only notes errors', { plays: [hanging((a) => a.error())] }, 1 * MINUTE],
  ];
  for (const [what, o, most] of cases)
    await t.test(what, async (t) => {
      const d = await ready(t, o);
      const run = wordOf((await d.phone.send(await d.thread(), SECRET))['runId']);
      await until('the plan has the message', () => heard(d, SECRET));
      // Stop the simulated clock at the deadline. The next model's HTTP round trip
      // can take real time on a busy runner but cannot give the program extra time.
      for (let passed = 0; passed < most; passed += 5_000) await d.waited(5_000);
      answeredByNext(d, { run, state: await d.settled(run), said: saidIn(d, run) });
    });
});

test('antigravity.whole: what was half said or done is not begun again by another model', async (t) => {
  const d = await ready(t, {
    plays: [
      hanging(async (a) => {
        await a.call('desk', { operation: 'read', args: {} });
        a.die();
      }),
    ],
  });
  const { run, said } = await send(d, 'Look at the desk.');
  // The order is not lost: it waits for the plan, and no other model takes it up (R-707).
  await waitsForModel(d, run);
  assert.ok(!said.includes(NEXT_SAID));
  assert.equal(d.desk.ran.length, 1);
});

/** The plan is the only model that may answer. */
function pauseNext(d: Lab): void {
  d.store.tx((tx) =>
    tx
      .prepare("UPDATE accounts SET paused = 1 WHERE json_extract(config, '$.provider.slug') = 'other'")
      .run(),
  );
}

test('antigravity.whole: with no other model the owner reads why, and not that a limit is reached', async (t) => {
  const d = await ready(t, { plays: [hanging((a) => a.die())] });
  pauseNext(d);
  const { run } = await send(d, 'Hello');
  await waitsForModel(d, run, /the program of Google gave no answer.*This goes on by itself/);
  const told = d.rows("SELECT blocks FROM messages WHERE role = 'system' AND run_id = ?", run);
  assert.equal(told.length, 1, JSON.stringify(told));
  assert.match(String(told[0]?.['blocks']), /the program of Google gave no answer/);
  assert.doesNotMatch(String(told[0]?.['blocks']), /limit|used up/);
});

test('antigravity.whole: with no other model an empty answer ends the run, and is not asked for again', async (t) => {
  const d = await ready(t, { plays: [(a) => a.end('SUCCESS')] });
  pauseNext(d);
  const { run, state } = await send(d, 'Hello');
  assert.equal(state, 'failed', why(d));
  const n = talks(d);
  assert.ok(n > 0, 'the plan was asked');
  await d.waited(60 * 60_000);
  assert.equal(talks(d), n);
  assert.equal(d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'], 'failed');
});

test('antigravity.whole: one that does something of its own is off until it is installed again', async (t) => {
  const d = await ready(t, { extra: ['run_command'] });
  const thread = await d.thread();
  answeredByNext(d, await send(d, SECRET, thread));
  assert.ok(!heard(d, SECRET), 'it is looked at before a word of the owner goes in');
  const n = d.google.starts;
  d.store.tx((tx) => tx.prepare('DELETE FROM breakers').run());
  answeredByNext(d, await send(d, 'And now?', thread));
  assert.equal(d.google.starts, n);
  const key = 'antigravity_unfit:' + ANTIGRAVITY_PINS.programVersion;
  assert.equal(d.rows('SELECT key FROM meta WHERE key = ?', key).length, 1, 'the hold survives a restart');
  const door = planDoors.get('antigravity')?.program();
  assert.ok(door?.step === 'failed' && /run_command/.test(door.reason ?? ''), JSON.stringify(door));
});

test('antigravity.whole: signing out ends it at the program and takes its folder away', async (t) => {
  const d = await ready(t);
  await answeredByPlan(d);
  const folder = join(d.root, 'runtimes', 'logins', 'antigravity', d.account);
  assert.ok(existsSync(folder));
  const from = d.google.purposes.length;
  assert.equal((await act(d, d.account, 'sign_out')).state, 'signed_out');
  assert.deepEqual(d.google.purposes.slice(from), ['status', 'sign_out', 'status']);
  assert.ok(!existsSync(folder));
  answeredByNext(d, await send(d, SECRET));
  assert.ok(!heard(d, SECRET));
});

test('antigravity.whole: a sign-out that the program does not carry out is said, and nothing uses the plan', async (t) => {
  const d = await ready(t, { keeps: true });
  await answeredByPlan(d);
  await assert.rejects(act(d, d.account, 'sign_out'));
  // It goes from the list at once, and Connections goes on telling Google.
  assert.ok(!(await doors(d)).signIns.some((s) => s.id === d.account));
  answeredByNext(d, await send(d, SECRET));
  assert.ok(!heard(d, SECRET));
});

test('antigravity.whole: work that the owner did not start uses the plan only by a leave', async (t) => {
  const d = await ready(t);
  const { run } = await send(d, 'Hello');
  const row = d.store.readTx((r) => readRun(r, run));
  const planner = d.host.port('planner');
  assert.equal(planner.plan({ ...row, attended: true }).lane, 'runtime');
  assert.equal(planner.plan({ ...row, attended: false }).lane, 'native');
  assert.equal(planner.plan({ ...row, automation: 'aut_1' }).lane, 'native');
});

const WORDS = 'Look at the shop.';
const marked = (d: Lab): unknown =>
  d.rows(
    'SELECT count(*) AS n FROM plan_turns WHERE account_id = ? AND marked_at IS NOT NULL',
    d.account,
  )[0]?.['n'];
const routineRun = (d: Lab): Record<string, unknown> | undefined =>
  d.rows('SELECT state, wait_ref FROM runs WHERE automation IS NOT NULL ORDER BY created_at DESC LIMIT 1')[0];
const leavesOf = (d: Lab): PlanLeaves => new PlanLeaves({ store: () => d.store, clock: d.host.clock });
/** A plan with a leave for whatever begins by itself, and a routine that is started. */
async function routine(d: Lab): Promise<void> {
  leavesOf(d).grant({ account: d.account, work: 'all', turnsPerDay: 10 });
  const app = automationApp(d.phone);
  await app.on(automation({ slug: 'shop', prompt: WORDS, why: WHY }));
  await app.run('shop');
}

test('antigravity.leave: with a leave a routine reaches the plan, and one turn is counted', async (t) => {
  const d = await ready(t);
  await d.host.need('scheduler');
  await routine(d);
  await until('the routine reached the plan', () => heard(d, WORDS));
  assert.equal(marked(d), 1);
});

/** A message of the owner that waits in this thread, as long as the test takes. */
function queueOwners(d: Lab, thread: string): void {
  const now = d.host.clock.now();
  const put = (id: string, source: string, state: string, lease: number | null): void => {
    d.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO runs (id, root_id, thread_id, bot, space, source, origin, mode, attended, state, model, lane,
             budget_micro, spent_micro, generation, lease_until, created_at)
           VALUES (?, ?, ?, 'primary', 'personal', ?, ?, 'ask', ?, ?, '', 'native', 0, 0, 0, ?, ?)`,
        )
        .run([
          ...[id, id, thread, source, source === 'owner' ? 'owner' : 'other'],
          ...[source === 'owner' ? 1 : 0, state, lease, now],
        ]),
    );
  };
  // One at work in the same thread keeps the message of the owner waiting for the whole test.
  put(`run_${'block'.padEnd(26, '0')}`, 'bot', 'running', now + 3_600_000);
  put(`run_${'ownerq'.padEnd(26, '0')}`, 'owner', 'queued', null);
}

test('antigravity.leave: the owner’s own message goes first, also while it only waits (R-637)', async (t) => {
  const d = await ready(t);
  await d.host.need('scheduler');
  queueOwners(d, await d.thread());
  await routine(d);
  await until(
    'the routine waits or has reached the plan',
    () => routineRun(d)?.['wait_ref'] === 'plan_busy' || heard(d, WORDS),
  );
  assert.equal(routineRun(d)?.['state'], 'needs_owner', why(d));
  assert.ok(!heard(d, WORDS));
  assert.equal(marked(d), 0);
});

const turns = (d: Lab): unknown[] =>
  d.rows('SELECT state FROM plan_turns WHERE account_id = ?', d.account).map((r) => r['state']);
/** A question of ours without any tool, under a leave for all of the owner's work. Null: the plan gave no answer. */
async function notice(d: Lab): Promise<string | null> {
  leavesOf(d).grant({ account: d.account, work: 'all', turnsPerDay: 20 });
  const said = await d.host.port('noticeOnPlan')({
    ...{ space: 'personal', bot: 'primary', threadId: await d.thread() },
    ...{ system: 'Sort what you are given.', body: WORDS },
    ...{ signal: new AbortController().signal, ms: 60_000 },
  });
  return said ?? null;
}
// R-637, points 6 and 11. Each comes when the turn is reserved already.
const STOPPERS: [string, (d: Lab, thread: string) => void][] = [
  ['a leave taken back', (d) => leavesOf(d).end(d.account, 'owner')],
  ['a message of the owner that comes', queueOwners],
];
for (const [what, stops] of STOPPERS) {
  test(`antigravity.leave: ${what} while the program starts leaves the model unasked`, async (t) => {
    let comes = (): void => undefined;
    const d = await ready(t, { starting: () => comes() });
    const thread = await d.thread();
    comes = () => stops(d, thread);
    assert.equal(await notice(d), null);
    assert.equal(talks(d), 1, 'the program was up');
    assert.deepEqual(d.google.heard, [], 'not even the test of ours went out');
    assert.equal(marked(d), 0);
    assert.deepEqual(turns(d), ['released']);
  });

  test(`antigravity.leave: ${what} during the test of ours keeps the words here, and the turn is used`, async (t) => {
    let comes = (): void => undefined;
    const d = await ready(t, { look: (a) => (comes(), a.use(10, 5), a.answer('ready')) });
    const thread = await d.thread();
    comes = () => stops(d, thread);
    assert.equal(await notice(d), null);
    assert.equal(d.google.heard.length, 1, 'the test of ours was a request');
    assert.ok(!heard(d, WORDS));
    assert.deepEqual(turns(d), ['used']);
  });
}

test('antigravity.leave: a routine whose leave goes during the test of ours has used its turn', async (t) => {
  let comes = (): void => undefined;
  const d = await ready(t, { look: (a) => (comes(), a.answer('ready')) });
  comes = () => leavesOf(d).end(d.account, 'owner');
  await d.host.need('scheduler');
  await routine(d);
  await until('the turn is over', () => turns(d).length > 0 && !turns(d).includes('held'));
  assert.deepEqual(turns(d), ['used']);
  assert.equal(d.google.heard.length, 1);
  assert.ok(!heard(d, WORDS));
});

/** A run at work that nobody attends, and a question within it that needs no tool. */
async function asksWithin(d: Lab): Promise<() => Promise<string | null | undefined>> {
  const [runId, threadId] = [idMaker(d.host.clock)('run'), await d.thread()];
  d.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane,
         budget_micro, spent_micro, generation, created_at)
       VALUES (?1, ?1, ?2, 'primary', 'personal', 'automation', 'ask', 0, 'queued', '', 'runtime', 0, 0, 0, ?3)`,
    ).run([runId, threadId, d.host.clock.now()]);
    writeOrigin(tx, runId, 'schedule');
    tx.prepare("UPDATE runs SET state = 'running' WHERE id = ?").run([runId]);
  });
  return () =>
    d.host.port('askOnPlan')({
      ...{ space: 'personal', bot: 'primary', threadId, runId },
      ...{ system: 'Read the city.', body: 'Paris', labels: { ...NONE, spaces: ['personal'] } },
      chain: [{ provider: 'fake', model: MODEL, profile: d.account }],
      output: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } },
      ...{ signal: new AbortController().signal, ms: 60_000, maxOutputTokens: 100 },
    });
}

test('antigravity.leave: while the program of one run starts, a second run on the sign-in starts none', async (t) => {
  let comes = (): void => undefined;
  const d = await ready(t, { starting: () => comes(), plays: [(a) => a.answer('{"city":"Paris"}')] });
  leavesOf(d).grant({ account: d.account, work: 'all', turnsPerDay: 10 });
  const [one, two] = [await asksWithin(d), await asksWithin(d)];
  const second: Promise<string | null | undefined>[] = [];
  // The first has reserved its turn by now, and has not sent anything.
  comes = () => {
    comes = () => undefined;
    assert.deepEqual([turns(d), marked(d)], [['held'], 0]);
    second.push(two());
  };
  assert.equal(await one(), '{"city":"Paris"}');
  assert.deepEqual(await Promise.all(second), [null]);
  assert.equal(talks(d), 1);
  assert.equal(d.google.heard.length, 2, 'one test of ours and one question');
  assert.deepEqual(turns(d), ['used']);
});

test('antigravity.leave: of two routines at once one is asked, and the other waits without a test of its own', async (t) => {
  const go = Promise.withResolvers<void>();
  const d = await ready(t, {
    look: async (a) => {
      await go.promise;
      a.answer('ready');
    },
  });
  await d.host.need('scheduler');
  await routine(d);
  const app = automationApp(d.phone);
  await app.on(automation({ slug: 'bank', prompt: 'Look at the bank.', why: WHY }));
  await app.run('bank');
  const waiting = () =>
    d.rows("SELECT id FROM runs WHERE automation IS NOT NULL AND wait_ref = 'plan_busy'").length;
  await until('one is asked and the other waits', () => d.google.heard.length > 0 && waiting() === 1);
  assert.equal(d.google.heard.length, 1);
  assert.deepEqual(turns(d), ['held']);
  go.resolve();
  await until('the first has its answer', () => turns(d)[0] === 'used');
});

const HALF = 'The lamp is green, as the web says.';
/** What the owner has of a run: what came on the screen, how often that was taken back, and what the bot has written. */
function screenOf(d: Lab, t: TestContext) {
  const [shown, taken]: [string[], string[]] = [[], []];
  const deltas = d.host.port('deltas');
  t.mock.method(deltas, 'push', (x: { text: string }) => void shown.push(x.text));
  t.mock.method(deltas, 'restart', (x: { messageId: string }) => void taken.push(x.messageId));
  return { shown, taken };
}
/** What the plan said came on the screen and went again, and is kept nowhere: in no message, and in no block that was told. */
function nothingKept(d: Lab, { shown, taken }: ReturnType<typeof screenOf>): void {
  assert.ok(shown.join('').includes(HALF), 'it came on the screen');
  assert.ok(taken.length > 0, 'and was taken back');
  const green = "'The lamp is green') > 0";
  assert.deepEqual(d.rows(`SELECT blocks FROM messages WHERE instr(blocks, ${green}`), []);
  assert.deepEqual(d.rows(`SELECT payload FROM events WHERE instr(payload, ${green}`), []);
  const door = planDoors.get('antigravity')?.program();
  assert.ok(door?.step === 'failed' && /search_web/.test(door.reason ?? ''), JSON.stringify(door));
}
/** It says something, uses a tool of ours, so that the words have long arrived, and ends so. */
const speaks =
  (ends: Play): Play =>
  async (a) => {
    a.offer([...LEFT, 'mcp_xinu_desk', 'search_web']);
    a.answer(HALF);
    await a.call('desk', { operation: 'read', args: {} });
    await ends(a);
  };

const TALKS: [string, Play][] = [
  ['answers', (a) => a.answer('Done.')],
  ['fails', (a) => a.end('ERROR', 'Error 503')],
];
for (const [what, ends] of TALKS)
  test(`antigravity.lock: a talk that ${what} under another tool list leaves no message of the bot`, async (t) => {
    const d = await ready(t, { plays: [speaks(ends)] });
    const screen = screenOf(d, t);
    const { run, state } = await send(d, 'What colour is the lamp?');
    assert.equal(state, 'failed', why(d));
    assert.equal(d.desk.ran.length, 1);
    nothingKept(d, screen);
    assert.deepEqual(d.rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", run), []);
    const told = d.rows("SELECT blocks FROM messages WHERE role = 'system' AND run_id = ?", run);
    assert.equal(told.length, 1, 'the owner reads that it came to nothing');
  });

test('antigravity.lock: a talk that is cut off by a sign-out is looked at before its words are kept', async (t) => {
  const spoke = Promise.withResolvers<void>();
  const d = await ready(t, { plays: [hanging(speaks(() => spoke.resolve()))] });
  const screen = screenOf(d, t);
  const run = wordOf((await d.phone.send(await d.thread(), 'What colour is the lamp?'))['runId']);
  await spoke.promise;
  // The program is off by then, and is not started to tell Google either. That is said, and is not what is tested here.
  await act(d, d.account, 'sign_out').catch(() => undefined);
  const state = () => d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'];
  await until('the turn is over', () => state() !== 'running' && state() !== 'queued');
  nothingKept(d, screen);
});

const ENDS: [string, Play][] = [
  ['a good answer', () => undefined],
  ['a failed one', (a) => a.end('ERROR', 'Error 503')],
];
for (const [what, ends] of ENDS)
  test(`antigravity.lock: ${what} under another tool list is no answer to a question without tools`, async (t) => {
    const d = await ready(t, {
      plays: [(a) => (a.offer([...LEFT, 'search_web']), a.answer('Sorted.'), ends(a))],
    });
    assert.equal(await notice(d), null);
    assert.ok(heard(d, WORDS), 'it was asked');
    assert.deepEqual(turns(d), ['used']);
    const door = planDoors.get('antigravity')?.program();
    assert.ok(door?.step === 'failed' && /search_web/.test(door.reason ?? ''), JSON.stringify(door));
  });

test('antigravity.whole: an unreadable first model list does not offer the API models', async (t) => {
  const d = await lab(t, { models: 'unknown format' });
  const state = await signIn(d);
  assert.match(state.text, /not available now/);
  assert.deepEqual(d.host.port('modelControl').models(d.account), []);
});

test('antigravity.leave: a restored account grants nothing to the next sign-in', async (t) => {
  const d = await lab(t);
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  leaves.grant({ account: d.account, work: 'all', turnsPerDay: 3 });
  const covers = () =>
    d.store.readTx((r) =>
      leaves.coversWork(r, { bot: 'primary', automation: null, mandate: null }, d.account),
    );
  assert.ok(covers());
  await signIn(d);
  assert.equal(covers(), false);
});

test('antigravity.leave: one signed grant covers tool-free noticing and can be taken back', async (t) => {
  const d = await ready(t, {
    plays: [(a) => a.answer(JSON.stringify({ items: [{ n: 1, is: 'owner_promises', line: 0 }] }))],
  });
  const account = d.account;
  const work = { kind: 'all' };
  const page = async () =>
    ((await d.phone.call('GET', '/models/leaves')) as unknown as ModelLeavesAnswer).plans.find(
      (x) => x.account === account,
    );
  const first = await page();
  assert.ok(first);
  assert.deepEqual(first.leaves, []);
  assert.equal(first.says.split('may suspend Antigravity access').length, 2);
  const authority = d.phone.own({
    kind: 'plan_leave',
    account,
    turnsPerDay: 20,
    work,
  }) as unknown as JsonObject;
  await d.phone.change('PUT', '/models/leaves', { authority });
  assert.equal((await page())?.leaves[0]?.turnsPerDay, 20);
  const judge = judgeBy(d.host, callParts(d.host, 'background'), new Finds(d.host));
  const answer = await judge(
    'personal',
    [{ from: 'owner', subject: 'Letter', lines: ['I will write.'], may: ['promise'] }],
    new AbortController().signal,
  );
  assert.deepEqual(answer, [{ kinds: [{ is: 'promise', line: 'I will write.' }] }], why(d));
  assert.ok(heard(d, 'I will write.'));
  const used = () =>
    d.rows("SELECT id FROM plan_turns WHERE account_id = ? AND state = 'used'", d.account).length;
  assert.equal(used(), 1);
  for (const turnsPerDay of [5, 0]) {
    await d.phone.change('POST', '/models/leaves/less', { account, work, turnsPerDay });
    assert.equal((await page())?.leaves[0]?.turnsPerDay ?? 0, turnsPerDay);
  }
  assert.equal(used(), 1);
});
