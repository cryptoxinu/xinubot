import { type PlanLane, planLanes } from '../../src/runtime/runtimes.ts';
/**
 * R-718, through the whole daemon: the owner allows work in the background to use a plan with one signature, sees what of
 * it is used, and takes it back with a tap. When the turns of a day are used up the next model goes on, and without one
 * the work waits for the next day and says so once. Nothing here writes a leave past the route.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, ModelLeavesAnswer, PlanLeaveWork } from '@xinu/proto';
import { Breakers } from '../../src/models/breakers.ts';
import { planHolds } from '../../src/runtime/claude-plan/holds.ts';
import type { SdkMessage } from '../../src/runtime/claude-plan/transport.ts';
import { Contexts } from '../../src/runtime/context.ts';
import { PlanLeaves } from '../../src/runtime/plan-leaves.ts';
import { lostModels } from '../../src/scheduler/models.ts';
import { HEALTH, NONE } from '../../src/tools/labels.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { asClaudePlan, lab, signIn } from '../support/codex-lab.ts';
import { until } from '../support/engine-start.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { connectMail, mailWorld, mayConnect } from '../support/mail-daemon.ts';
import {
  type PlanDaemon,
  type Step,
  answers,
  planDaemon,
  planSignIn,
  resultOk,
  say,
} from '../support/plan-daemon.ts';
import { saidIn } from '../support/model-away.ts';
import { accountId } from '../support/sign-in.ts';
import { BEHIND, SECOND, main, says, second } from '../support/two-models.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const ALL: PlanLeaveWork = { kind: 'all' };
const only = (slug: string): PlanLeaveWork => ({ kind: 'automation', bot: 'primary', slug });

const leaves = async (d: WholeDaemon): Promise<ModelLeavesAnswer> =>
  (await d.phone.call('GET', '/models/leaves')) as unknown as ModelLeavesAnswer;
const allow = async (
  d: WholeDaemon,
  account: string,
  turnsPerDay: number,
  work: PlanLeaveWork = ALL,
): Promise<ModelLeavesAnswer> => {
  const body = { kind: 'plan_leave' as const, account, turnsPerDay, work: work as unknown as JsonObject };
  const authority = d.phone.own(body) as unknown as JsonObject;
  return (await d.phone.change('PUT', '/models/leaves', { authority })) as unknown as ModelLeavesAnswer;
};
const less = async (
  d: WholeDaemon,
  account: string,
  turnsPerDay: number,
  work: PlanLeaveWork = ALL,
): Promise<ModelLeavesAnswer> =>
  (await d.phone.change('POST', '/models/leaves/less', {
    ...{ account, turnsPerDay, work: work as unknown as JsonObject },
  })) as unknown as ModelLeavesAnswer;

interface RunRow {
  id: string;
  state: string;
  ref: string | null;
}
const runsOf = (d: WholeDaemon): RunRow[] =>
  d
    .rows(
      "SELECT id, state, wait_ref AS ref FROM runs WHERE automation IN ('shop', 'post', 'garden') ORDER BY rowid",
    )
    .map((r) => ({
      ...{ id: String(r['id']), state: String(r['state']) },
      ref: typeof r['ref'] === 'string' ? r['ref'] : null,
    }));
const isResting = (r: RunRow | undefined): boolean =>
  r !== undefined && r.state !== 'queued' && r.state !== 'running';
const sent = (d: WholeDaemon): number =>
  d.rows('SELECT id FROM plan_turns WHERE marked_at IS NOT NULL').length;
/** What said that the turns are used up, by its state. */
const told = (d: WholeDaemon): string[] =>
  d
    .rows(
      `SELECT state, json_extract(body, '$.text') AS text FROM cards
         WHERE kind = 'notice' AND json_extract(body, '$.code') LIKE 'plan_share_used:%' ORDER BY rowid`,
    )
    .map((c) => String(c['state']));

// These scripted answers send no card. A routine that ends quietly has this state even when the model answered.
const QUIET = 'nothing_to_do';
/** A prompt-only routine runs once in 24 hours. Separate routines share the plan's daily allowance. */
async function withPlan(
  t: Parameters<typeof planDaemon>[0],
  o: Parameters<typeof planDaemon>[2] = {},
  steps: Step[] = [answers('From the plan.')],
): Promise<{ d: PlanDaemon; account: string; fire: (slug?: string) => Promise<RunRow> }> {
  const d = await planDaemon(t, steps, { force: false, ...o });
  await d.host.need('scheduler');
  const account = planSignIn(d);
  const fire = await routines(d, o.signIns === undefined ? undefined : [main, second]);
  return { d, account, fire };
}

// A vendor limit is not passed on to another login of the same vendor before the owner chooses Automatic (R-148).
// Have both programs signed in before the owner chooses the models for each routine.
async function twoPlans(t: Parameters<typeof lab>[0], first: Step, spare?: typeof SECOND) {
  const d = await lab(t, {}, { claude: [first], ...(spare === undefined ? {} : { third: spare }) });
  await signIn(d);
  const account = asClaudePlan(d);
  await d.host.need('scheduler');
  const models = [second, main];
  if (spare !== undefined) models.push({ provider: spare.slug, model: spare.model });
  const fire = await routines(d, models);
  return { d, account, other: d.account, fire };
}

async function routines(d: WholeDaemon, models?: (typeof main)[]) {
  const app = automationApp(d.phone);
  const trigger = { kind: 'once' as const, at: d.host.clock.now() + 48 * HOUR };
  for (const slug of ['shop', 'post', 'garden'])
    await app.on(
      automation({
        ...{ slug, name: `The ${slug}`, prompt: `Look at the ${slug}.`, why: WHY, trigger },
        ...(models === undefined ? {} : { models }),
      }),
    );
  const fire = async (slug = 'shop'): Promise<RunRow> => {
    const before = runsOf(d).length;
    const fired = await app.run(slug);
    assert.notEqual(fired['state'], 'not', JSON.stringify(fired));
    await until('the routine rests', () => runsOf(d).length > before && isResting(runsOf(d).at(-1)), 20_000);
    return runsOf(d).at(-1) ?? assert.fail('no run');
  };
  return fire;
}

test('allowance.signed: with one signature a routine runs on the Claude plan, and the page says what is used', async (t) => {
  const { d, account, fire } = await withPlan(t);
  const before = await leaves(d);
  assert.equal(before.suggested, 20);
  const [plan] = before.plans;
  assert.equal(plan?.account, account);
  assert.deepEqual(plan.leaves, [], 'nothing is allowed until the owner says so');
  assert.equal(plan.says.split("Anthropic's terms").length, 2);
  assert.deepEqual(plan.fallbacks, [], 'no other model may take over');
  assert.deepEqual(
    before.routines
      .filter((r) => ['shop', 'post', 'garden'].includes(r.slug))
      .map((r) => r.name)
      .sort(),
    ['The garden', 'The post', 'The shop'],
  );

  const after = await allow(d, account, 20);
  assert.deepEqual(after.plans[0]?.leaves, [{ work: ALL, turnsPerDay: 20, usedToday: 0 }]);
  assert.equal((await fire()).state, QUIET);
  assert.equal(d.probe.sessions[0]?.pushed.length, 1);
  assert.equal(sent(d), 1);
  assert.deepEqual((await leaves(d)).plans[0]?.leaves, [{ work: ALL, turnsPerDay: 20, usedToday: 1 }]);
});

test('allowance.codex: the same for the ChatGPT plan', async (t) => {
  const d = await lab(t);
  await d.host.need('scheduler');
  await signIn(d);
  assert.equal((await leaves(d)).plans[0]?.says.split('OpenAI advises a key').length, 2);
  await allow(d, d.account, 20);
  const app = automationApp(d.phone);
  await app.on(automation({ slug: 'shop', prompt: 'Look at the shop.', why: WHY }));
  await app.run('shop');
  await until('the routine rests', () => isResting(runsOf(d).at(-1)), 20_000);
  assert.ok(d.codex.heard.includes('Look at the shop.'));
  assert.equal(sent(d), 1);
});

test('allowance.next_model: when the turns of the day are used up, the next model that is allowed goes on', async (t) => {
  const { d, account, fire } = await withPlan(t, {
    signIns: [BEHIND],
    native: () => says('other', 'By key.'),
  });
  await allow(d, account, 1);
  assert.match(
    (await leaves(d)).plans[0]?.fallbacks?.find((f) => f.work.kind === 'all')?.next ?? '',
    /paid key/i,
  );
  assert.equal((await fire()).state, QUIET);
  assert.equal(sent(d), 1, 'the first used the plan');
  assert.equal((await fire('post')).state, QUIET);
  assert.deepEqual(
    d.script.seen.map((s) => s.provider),
    ['other'],
  );
  d.script.check();
  assert.equal(sent(d), 1, 'the second was not sent to the plan');
  assert.deepEqual(told(d), [], 'nobody has to hear of that');
});

test('allowance.scope: each routine sees its actual next model, passing over a spent plan to a paid key', async (t) => {
  const spare = { ...SECOND, id: 'C', slug: 'spare', model: 'third' };
  const { d, account, other, fire } = await twoPlans(t, answers('From Claude.'), spare);
  const next = (page: ModelLeavesAnswer, slug: string): string | undefined =>
    page.plans
      .find((plan) => plan.account === account)
      ?.fallbacks?.find((f) => f.work.kind === 'automation' && f.work.slug === slug)?.next;
  const before = await allow(d, other, 1, only('shop'));
  assert.ok(next(before, 'shop'));
  assert.doesNotMatch(next(before, 'shop') ?? '', /paid key/i);
  assert.match(next(before, 'post') ?? '', /paid key/i);
  assert.equal((await fire()).state, QUIET);
  assert.equal(d.rows("SELECT id FROM plan_turns WHERE account_id = ? AND state = 'used'", other).length, 1);
  const after = await allow(d, account, 5, only('shop'));
  assert.match(next(after, 'shop') ?? '', /paid key/i);
  d.store.tx((tx) => tx.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([accountId(spare.id)]));
  assert.equal(next(await leaves(d), 'shop'), undefined);
});

test('allowance.waits: with no other model it waits, says so once, and goes on as soon as more is allowed', async (t) => {
  const { d, account, fire } = await withPlan(t);
  await allow(d, account, 1);
  await fire();
  const waiting = [await fire('garden'), await fire('post')];
  for (const run of waiting) assert.deepEqual([run.state, run.ref], ['needs_owner', 'plan_busy']);
  assert.deepEqual(told(d), ['open'], 'two wait, and the owner hears it once');
  assert.equal(sent(d), 1);

  await allow(d, account, 20);
  await until('both went on', () => runsOf(d).every((r) => r.state === QUIET), 20_000);
  assert.equal(sent(d), 3);
  assert.deepEqual(told(d), ['superseded'], 'what said that they wait is gone');
  assert.deepEqual(d.rows('SELECT run_id FROM plan_waits'), []);
});

test('allowance.next_day: what waits goes on by itself when the next day begins', async (t) => {
  const { d, account, fire } = await withPlan(t);
  const { newDayAt } = await allow(d, account, 1);
  await fire();
  const run = await fire('post');
  assert.equal(run.state, 'needs_owner');
  const state = (): string | undefined => runsOf(d).find((r) => r.id === run.id)?.state;
  const left = newDayAt - d.host.clock.now();
  if (left > 2 * HOUR) {
    await d.waited(left - HOUR);
    assert.equal(state(), 'needs_owner', 'not before the day is over');
  }
  await d.waited(newDayAt - d.host.clock.now() + 1_000);
  await until('it went on', () => state() === QUIET, 20_000);
  assert.equal(sent(d), 2);
});

test('allowance.less: fewer or none takes a tap, and more takes a signature', async (t) => {
  const { d, account, fire } = await withPlan(t);
  await allow(d, account, 20);
  assert.equal((await less(d, account, 5)).plans[0]?.leaves[0]?.turnsPerDay, 5);
  await assert.rejects(less(d, account, 6), (e: { code?: string }) => e.code === 'needs_approval');
  assert.deepEqual((await less(d, account, 0)).plans[0]?.leaves, []);
  assert.deepEqual((await less(d, account, 0)).plans[0]?.leaves, [], 'once more does no harm');
  assert.equal((await fire()).state, 'failed');
  assert.equal(sent(d), 0, 'what was taken back is not used');
});

test('allowance.taken_back: what waits for its share hears at once that the leave is gone', async (t) => {
  const { d, account, fire } = await withPlan(t);
  await allow(d, account, 1);
  await fire();
  assert.equal((await fire('post')).state, 'needs_owner');
  await less(d, account, 0);
  assert.deepEqual(told(d), ['superseded']);
  await until('it came to rest', () => runsOf(d).at(-1)?.state === 'failed', 20_000);
  assert.equal(sent(d), 1);
});

test('allowance.one: a leave for one routine is for that one alone', async (t) => {
  const { d, account, fire } = await withPlan(t);
  const said = await allow(d, account, 5, only('shop'));
  assert.deepEqual(said.plans[0]?.leaves, [
    { work: only('shop'), name: 'The shop', turnsPerDay: 5, usedToday: 0 },
  ]);
  assert.equal((await fire('post')).state, 'failed');
  assert.equal(sent(d), 0);
  assert.equal((await fire('shop')).state, QUIET);
  assert.equal(sent(d), 1);
  await assert.rejects(
    allow(d, account, 5, only('nothing')),
    (e: { code?: string }) => e.code === 'not_found',
  );
});

test('allowance.replaced: a new signature takes the place of the one before it, a larger one too', async (t) => {
  const { d, account, fire } = await withPlan(t);
  await allow(d, account, 20);
  const now = await allow(d, account, 1);
  assert.deepEqual(now.plans[0]?.leaves, [{ work: ALL, turnsPerDay: 1, usedToday: 0 }]);
  await fire();
  assert.equal((await fire('post')).state, 'needs_owner', 'the twenty of before do not count any more');
  assert.equal(sent(d), 1);
});

test('allowance.not_mine: a leave that was signed by a device that was never the owner’s ends with it', async (t) => {
  const { d, account } = await withPlan(t);
  await allow(d, account, 20);
  const own = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  assert.deepEqual(
    d.store.tx((tx) => own.takeBackIn(tx, ['dev_other'])),
    [],
  );
  assert.equal(d.store.tx((tx) => own.takeBackIn(tx, [d.phone.id])).length, 1);
  assert.deepEqual((await leaves(d)).plans[0]?.leaves, []);
});

test('allowance.no_plan: a signature for a sign-in that is no plan of the owner’s allows nothing', async (t) => {
  const { d } = await withPlan(t);
  await assert.rejects(
    allow(d, 'acc_01JZ0000000000000000000000', 20),
    (e: { code?: string }) => e.code === 'not_found',
  );
  assert.deepEqual(d.rows('SELECT id FROM plan_leaves'), []);
});

test('allowance.private: another device can neither see nor reduce a private routine', async (t) => {
  const { d, account } = await withPlan(t);
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const thread = await d.thread();
  d.store.tx((tx) => {
    tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, thread]);
    tx.prepare("UPDATE automations SET origin_thread = ? WHERE slug = 'shop'").run([thread]);
  });
  await allow(d, account, 5, only('shop'));
  const seen = await other.call('GET', '/models/leaves');
  assert.doesNotMatch(JSON.stringify(seen), /shop/i);
  await assert.rejects(
    other.change('POST', '/models/leaves/less', {
      account,
      work: only('shop') as unknown as JsonObject,
      turnsPerDay: 0,
    }),
    { code: 'not_found' },
  );
  assert.equal((await leaves(d)).plans[0]?.leaves.length, 1);
});

test('allowance.atomic: no used turn can commit ahead of its answer and usage', async (t) => {
  const { d, account, fire } = await withPlan(t);
  await allow(d, account, 5);
  // Stop exactly where the final answer would replace the open step. The previous implementation
  // had already committed the turn and usage in separate transactions by now.
  const swap = Object.getOwnPropertyDescriptor(Contexts.prototype, 'swap')?.value as Contexts['swap'];
  const broken = t.mock.method(Contexts.prototype, 'swap', function (this: Contexts, tx, stepId, to) {
    if (tx.prepare("SELECT 1 FROM steps WHERE id = ? AND status = 'done'").get([stepId]) !== undefined)
      throw new Error('lost before answer');
    swap.call(this, tx, stepId, to);
  } satisfies Contexts['swap']);
  const run = await fire();
  assert.ok(broken.mock.callCount() >= 2);
  assert.equal(sent(d), 1);
  assert.equal(run.state, 'failed');
  assert.equal(
    d.rows('SELECT state_reason FROM runs WHERE id = ?', run.id)[0]?.['state_reason'],
    'answer_not_saved',
  );
  assert.deepEqual(
    d
      .rows('SELECT s.status FROM steps s JOIN plan_turns p ON p.step_id = s.id WHERE p.run_id = ?', run.id)
      .map((r) => r['status']),
    ['failed'],
  );
  assert.deepEqual(
    d.rows('SELECT state FROM plan_turns').map((r) => r['state']),
    ['used'],
  );
  assert.deepEqual(
    d.rows('SELECT input, output FROM usage WHERE run_id = ?', run.id).map((r) => [r['input'], r['output']]),
    [[10, 5]],
  );
  broken.mock.restore();
  assert.equal((await fire('post')).state, QUIET);
  assert.equal(sent(d), 2);
});

test('allowance.assignment: a plan can be named before a leave, but never for a message from outside', async (t) => {
  const { d, account, fire } = await twoPlans(t, answers('From Claude.'));
  const parts = { modelControl: () => d.host.port('modelControl') };
  const job = automation({ prompt: 'Read the orders.', why: WHY, models: [second] });
  assert.deepEqual(lostModels(parts, job), []);
  assert.equal((await fire()).state, 'failed');
  assert.equal(sent(d), 0, 'naming two plans grants neither');
  await allow(d, account, 5);
  const message = { kind: 'message' as const, account: 'acc_mail', filter: [] };
  assert.deepEqual(lostModels(parts, { ...job, trigger: message }), [second]);
  assert.deepEqual(lostModels(parts, { ...job, trigger: { kind: 'group', any: [job.trigger, message] } }), [
    second,
  ]);
});

const limitFrames = (ms = HOUR): SdkMessage[] => [
  { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Date.now() + ms } },
  resultOk(),
];
const limited: Step = () => Promise.resolve(limitFrames());

test('allowance.quota_wake: another allowed plan ends a vendor wait at once', async (t) => {
  const { d, account, other, fire } = await twoPlans(t, limited);
  await allow(d, account, 5);
  assert.equal((await fire()).ref, 'plan_quota');
  await allow(d, other, 5, only('shop'));
  await assert.doesNotReject(until('the new plan answered', () => runsOf(d).at(-1)?.state === QUIET, 20_000));
  assert.equal(d.rows("SELECT id FROM plan_turns WHERE account_id = ? AND state = 'used'", other).length, 1);
});

test('allowance.reauth: only a fresh sign-in lifts the hold early', async (t) => {
  const { d, account, fire } = await withPlan(t, {}, [limited, answers('Back again.')]);
  await allow(d, account, 5);
  assert.equal((await fire()).ref, 'plan_quota');
  const store = () => d.store;
  const clock = d.host.clock;
  const holds = planHolds({
    breakers: new Breakers(store, clock),
    store,
    clock,
    runtime: 'claude',
    wake: () => d.host.port('signals').limitChanged(),
  });
  const key = { provider: 'fake', profile: account };
  holds.signInOk(key, holds.heardSignIn(key));
  assert.ok(holds.limitedUntil(key));
  holds.signInOk(key);
  assert.equal(holds.limitedUntil(key), null);
  await until('the new sign-in answered', () => runsOf(d).at(-1)?.state === QUIET, 20_000);
  assert.equal(sent(d), 2);
});

test('allowance.quota: a first vendor limit leaves an ordinary routine waiting for the reset', async (t) => {
  const { d, account, fire } = await withPlan(t, {}, [limited, answers('Back again.')]);
  await allow(d, account, 5);
  const waiting = await fire();
  assert.equal(waiting.state, 'needs_owner');
  assert.equal(waiting.ref, 'plan_quota');
  await d.waited(2 * HOUR);
  await until('the routine resumes after the limit', () => runsOf(d).at(-1)?.state === QUIET, 20_000);
  assert.equal(sent(d), 2);
});

/** A part of the work of a routine, in a talk of its own. Gives how it stands once it rests or, after a wait, has ended. */
async function part(
  d: WholeDaemon,
  of: RunRow,
): Promise<{ id: string; rests: () => Promise<RunRow>; ends: () => Promise<RunRow> }> {
  const threadId = await d.thread();
  const id = d.store.tx((tx) => {
    const runId = d.host.port('linkedRuns').begin(tx, {
      ...{ link: 'spawn', from: of.id, stepId: 'stp_of_the_routine', threadId, bot: 'primary' },
      ...{ space: 'personal', mode: 'ask', attended: false, budgetMicro: 1_000_000, answers: 'call' },
    });
    const blocks = [{ type: 'text' as const, text: 'Do the part.' }];
    tx.putMessage({ role: 'peer', source: 'bot', origin: 'agent', threadId, runId, blocks });
    return runId;
  });
  d.host.port('engine').notify(threadId);
  const now = (): RunRow => {
    const [r] = d.rows('SELECT state, wait_ref AS ref FROM runs WHERE id = ?', id);
    return { id, state: String(r?.['state']), ref: typeof r?.['ref'] === 'string' ? r['ref'] : null };
  };
  const rests = async (): Promise<RunRow> => {
    await until('the part rests', () => isResting(now()), 20_000);
    return now();
  };
  // What wakes it comes a moment after the time has passed, and until then it still waits.
  const ends = async (): Promise<RunRow> => {
    await until('the part ends', () => isResting(now()) && now().state !== 'needs_owner', 20_000);
    return now();
  };
  return { id, rests, ends };
}
const HALF = 'Here is the st';
const WHOLE = 'Here is the whole answer.';
/** Some words, and then what ends the turn. */
const halfThen =
  (...frames: SdkMessage[]): Step =>
  () =>
    Promise.resolve([say(HALF), ...frames]);

test('allowance.part_quota: a part that waits for the reset keeps no half answer beside the whole one', async (t) => {
  const { d, account, fire } = await withPlan(t, {}, [
    answers('Begun.'),
    halfThen(...limitFrames(5 * MINUTE)),
    answers(WHOLE),
  ]);
  await allow(d, account, 5);
  const child = await part(d, await fire());
  const waiting = await child.rests();
  assert.deepEqual([waiting.state, waiting.ref], ['needs_owner', 'plan_quota'], d.lines.slice(-12).join(''));
  assert.deepEqual(saidIn(d, child.id), []);
  // The time that a part waits is a part of its own time, so the reset has to come before that is over.
  await d.waited(6 * MINUTE);
  assert.equal((await child.ends()).state, 'succeeded', d.lines.slice(-12).join(''));
  assert.deepEqual(saidIn(d, child.id), [WHOLE]);
});

test('allowance.part_busy: nor does one that waits for the turns of the next day', async (t) => {
  const { d, account, fire } = await withPlan(t, {}, [
    answers('Begun.'),
    halfThen(
      { type: 'assistant', message: { content: [] }, error: 'authentication_failed' },
      resultOk({ is_error: true }),
    ),
  ]);
  await allow(d, account, 2);
  const child = await part(d, await fire());
  const waiting = await child.rests();
  assert.deepEqual([waiting.state, waiting.ref], ['needs_owner', 'plan_busy'], d.lines.slice(-12).join(''));
  assert.deepEqual(saidIn(d, child.id), []);
});

test('allowance.wake: signing another plan wakes work waiting on the first one', async (t) => {
  const { d, account, other, fire } = await twoPlans(t, answers('From Claude.'));
  await allow(d, account, 1);
  assert.equal((await fire()).state, QUIET);
  assert.equal((await fire('post')).state, 'needs_owner');
  await allow(d, other, 5, only('post'));
  await until('the second sign-in answers', () => runsOf(d).at(-1)?.state === QUIET, 20_000);
  assert.equal(d.rows("SELECT id FROM plan_turns WHERE account_id = ? AND state = 'used'", other).length, 1);
});

test('allowance.mail: a real look at a mailbox judges a promise on the signed plan', async (t) => {
  const web = await startFixtureWeb(t);
  const world = mailWorld(web);
  const { d, account } = await withPlan(t, { mail: { web, rules: mayConnect, sorts: true } }, [
    answers('{"items":[{"n":1,"is":"owner_promises","line":0}]}'),
  ]);
  assert.equal(await d.host.need('finders'), 'ready');
  await allow(d, account, 5);
  const owner = { id: 'sam', email: 'sam@home.example' };
  const box = world.mails.box(owner);
  await connectMail(d, world, 'google', owner);
  const keptAt = (): number => {
    const row = d.rows("SELECT position FROM cursors WHERE stream = 'finders'")[0]?.['position'];
    return row === undefined ? 0 : (JSON.parse(row as string) as { at: number }).at;
  };
  const look = async (): Promise<void> => {
    const before = keptAt();
    await d.waited(16 * 60_000);
    await until('the look finished', () => keptAt() > before, 20_000);
  };
  await look();
  box.sent({
    to: ['Dana Reed <dana@firm.example>'],
    subject: 'The plan',
    text: "I'll send you the plan by Friday.",
    at: d.host.clock.now(),
  });
  await look();
  assert.equal(sent(d), 1);
  assert.deepEqual(d.probe.sessions[0]?.opts.tools, []);
  assert.match(JSON.stringify(d.probe.sessions[0]?.pushed), /The plan/);
  await until(
    'the promise was found',
    () => d.rows("SELECT 1 FROM finds WHERE kind = 'promise' AND state = 'found'").length === 1,
  );
  assert.equal(d.script.seen.length, 0);
});

function askToday(d: PlanDaemon, threadId: string) {
  const notice = d.host.optional('noticeOnPlan');
  assert.ok(notice);
  return notice({
    threadId,
    space: 'personal',
    bot: 'primary',
    system: 'Classify the supplied items.',
    body: '<mails>[]</mails>',
    signal: new AbortController().signal,
    ms: 10_000,
  });
}

test('allowance.health: a health label before or during startup keeps the prompt off the plan', async (t) => {
  const { d, account } = await withPlan(t);
  await allow(d, account, 6);
  const label = (id: string) =>
    d.store.tx((tx) =>
      d.host.port('labels').add(tx, id, { ...NONE, private: true, privateSources: [HEALTH] }, ''),
    );
  const before = await d.thread();
  label(before);
  assert.equal(await askToday(d, before), null);
  assert.equal(d.probe.sessions.length, 0);
  const during = await d.thread();
  const open = d.probe.open.bind(d.probe);
  t.mock.method(d.probe, 'open', ((options) => {
    label(during);
    return open(options);
  }) satisfies typeof open);
  assert.equal(await askToday(d, during), null);
  assert.deepEqual(d.probe.sessions[0]?.pushed, []);
  assert.equal(sent(d), 0);
});

test('allowance.notice_queued: a queued run keeps its place ahead of Today', async (t) => {
  const { d, account } = await withPlan(t);
  await allow(d, account, 6);
  const threadId = await d.thread();
  const now = d.host.clock.now();
  const put = (name: string, state: string, lease: number | null): void => {
    const id = `run_${name.padEnd(26, '0')}`;
    d.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO runs (id,root_id,thread_id,bot,space,source,mode,attended,state,model,lane,budget_micro,spent_micro,generation,lease_until,created_at)
          VALUES (?1,?1,?2,'primary','personal','automation','ask',0,?3,'','runtime',0,0,0,?4,?5)`,
        )
        .run([id, threadId, state, lease, now]),
    );
  };
  // One at work in the same thread keeps the other waiting for the whole test.
  put('block', 'running', now + HOUR);
  put('waiting', 'queued', null);
  assert.equal(await askToday(d, threadId), null);
  assert.equal(d.probe.sessions.length, 0);
  assert.equal(d.rows('SELECT id FROM runs WHERE thread_id=?', threadId).length, 2);
});

test('allowance.today: signed, tool-free and limited to a fifth, with no effect on foreign work', async (t) => {
  const { d, account } = await withPlan(t);
  const threadId = await d.thread();
  const ask = () => askToday(d, threadId);
  assert.equal((await ask()) ?? null, null);
  await allow(d, account, 5, only('shop'));
  assert.equal((await ask()) ?? null, null);
  assert.equal(d.probe.sessions.length, 0);
  // A fifth of six is still one turn.
  await allow(d, account, 6);
  assert.equal(await ask(), 'From the plan.');
  const [notice] = d.rows(
    "SELECT origin, is_origin_said, state, ended_at FROM runs WHERE thread_id = ? AND source = 'automation'",
    threadId,
  );
  assert.equal(notice?.['origin'], 'owner');
  assert.equal(notice?.['is_origin_said'], 1);
  assert.equal(notice?.['state'], 'succeeded');
  assert.equal(typeof notice?.['ended_at'], 'number');
  assert.deepEqual(d.probe.sessions[0]?.opts.mcpServers['xinu']?.tools, []);
  assert.deepEqual(d.probe.sessions[0]?.opts.tools, []);
  assert.equal(await ask(), null);
  assert.equal(sent(d), 1);
  assert.equal((await leaves(d)).plans[0]?.leaves[0]?.usedToday, 1);
  assert.equal(d.rows("SELECT id FROM usage WHERE step_id LIKE 'quiet:today:%'").length, 1);
  assert.deepEqual(told(d), []);
  const line = 'I have used my share for noticing today; I go on tomorrow. What you ordered is not affected.';
  for (const path of ['/today', '/health']) {
    const page = await d.phone.call('GET', path);
    assert.equal(JSON.stringify(page).split(line).length - 1, 1, path);
  }
  assert.equal(d.rows("SELECT id FROM cards WHERE body LIKE '%share for noticing%'").length, 0);
  assert.equal(d.rows('SELECT id FROM messages WHERE run_id IN (SELECT run_id FROM plan_turns)').length, 0);
  const trigger = { kind: 'once' as const, at: d.host.clock.now() + 60_000 };
  await automationApp(d.phone).on(
    automation({ slug: 'ordered', prompt: 'Read the orders.', why: WHY, trigger }),
  );
  await d.waited(65_000);
  await until(
    'the ordered schedule ran',
    () => d.rows("SELECT 1 FROM runs WHERE automation = 'ordered' AND state = 'nothing_to_do'").length === 1,
    20_000,
  );
  assert.equal(sent(d), 2);
});

test('allowance.notice_gate: a queued prompt is marked only when the adapter sends it', async (t) => {
  const { d, account } = await withPlan(t);
  await allow(d, account, 20);
  const thread = await d.thread();
  const open = d.probe.open.bind(d.probe);
  let checked = false;
  t.mock.method(d.probe, 'open', ((options) => {
    const session = open(options);
    Object.assign(session, { gatesSend: true });
    const push = session.push.bind(session);
    session.push = (message, gate) => {
      d.store.tx((tx) => tx.prepare('UPDATE accounts SET paused=1 WHERE id=?').run([account]));
      checked = gate !== undefined;
      if (gate?.() === false) void session.close();
      else push(message);
    };
    return session;
  }) satisfies typeof open);
  assert.equal(await askToday(d, thread), null);
  assert.equal(checked, true);
  assert.equal(sent(d), 0);
  assert.deepEqual(d.probe.sessions[0]?.pushed, []);
});
test('allowance.notice_next: a refusal before send leaves the next ordinary model available', async (t) => {
  const { d, account } = await withPlan(t, { signIns: [BEHIND], native: () => says('other', 'By key.') });
  await allow(d, account, 20);
  const choice = d.host.port('modelChoice');
  const resolve = choice.resolve.bind(choice);
  t.mock.method(choice, 'resolve', ((...args) => ({
    ...resolve(...args),
    chain: [main, second],
  })) satisfies typeof resolve);
  const lane = planLanes.get('claude');
  assert.ok(typeof lane?.notice === 'function');
  let tried = false;
  t.mock.method(lane as Required<PlanLane>, 'notice', () => {
    tried = true;
    return Promise.resolve(null);
  });
  assert.equal(await askToday(d, await d.thread()), undefined);
  assert.ok(tried);
  assert.equal(sent(d), 0);
});
test('allowance.notice_error: an assistant limit holds the plan even without a result', async (t) => {
  const { d, account } = await withPlan(t, {}, [
    () => Promise.resolve([{ type: 'assistant', message: { content: [] }, error: 'rate_limit' }]),
  ]);
  await allow(d, account, 20);
  assert.equal(await askToday(d, await d.thread()), null);
  assert.ok(planLanes.get('claude')?.planLimited(account) != null);
  assert.equal(sent(d), 1);
});
test('allowance.notice_seconds: the breaker reads a vendor reset in seconds', async (t) => {
  let reset = 0;
  const { d, account } = await withPlan(t, {}, [
    () =>
      Promise.resolve([
        { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: reset } },
      ]),
  ]);
  reset = Math.floor((d.host.clock.now() + HOUR) / 1000);
  await allow(d, account, 20);
  assert.equal(await askToday(d, await d.thread()), null);
  assert.equal(planLanes.get('claude')?.planLimited(account), reset * 1000);
});
test('allowance.notice_paid: a billing error ends the grant', async (t) => {
  const { d, account } = await withPlan(t, {}, [
    () => Promise.resolve([{ type: 'assistant', message: { content: [] }, error: 'billing_error' }]),
  ]);
  await allow(d, account, 20);
  assert.equal(await askToday(d, await d.thread()), null);
  assert.deepEqual((await leaves(d)).plans[0]?.leaves, []);
  assert.equal(sent(d), 1);
});
