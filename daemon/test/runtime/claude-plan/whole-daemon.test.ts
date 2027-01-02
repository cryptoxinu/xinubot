/**
 * The `claude-plan` lane through the WHOLE daemon (real gateway, planner, worker, executor, policy, store, history),
 * with only the vendor program scripted at the transport ({@link planDaemon}). This file is the ground truth for the
 * round-B audit: each `audit N*` test holds a defect the audit found, and fails until that defect is fixed.
 */
import assert from 'node:assert/strict';
import { copyFileSync, rmSync } from 'node:fs';
import { test } from 'node:test';
import type { ApprovalCard, Json, JsonObject } from '@xinu/proto';
import { Breakers } from '../../../src/models/breakers.ts';
import { readRun } from '../../../src/engine/rows.ts';
import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import { planHolds } from '../../../src/runtime/claude-plan/holds.ts';
import { dataDir } from '../../../src/store/datadir.ts';
import { STILL_OPEN } from '../../../src/runtime/claude-plan/message.ts';
import type { SdkMessage } from '../../../src/runtime/claude-plan/transport.ts';
import type { Tool } from '../../../src/tools/types.ts';
import type { TestContext } from 'node:test';
import { factsOf, fakeTool, words } from '../../support/tool-start.ts';
import { typed } from '../../support/temp-store.ts';
import { until } from '../../support/model-lab.ts';
import type { WholeDaemon } from '../../support/whole-daemon.ts';
import type { Step } from '../../support/plan-daemon.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import { filler } from '../../support/loop-lab.ts';
import { Eyes, copied } from '../../pictures/support/eyes.ts';
import { automationApp } from '../../support/automation-app.ts';
import { WHY, automation } from '../../support/automations.ts';
import { SECOND, SEES, fails, fixed, lines, main, says, second } from '../../support/two-models.ts';
import { imagesIn } from '../../pictures/support/whole.ts';
import { accountId } from '../../support/sign-in.ts';
import {
  type PlanDaemon,
  type ProbeSession,
  answers,
  callsTool,
  planDaemon,
  planSignIn,
  resultOk,
  say,
} from '../../support/plan-daemon.ts';

/** The text the child was handed when a session opened: its first pushed user message. */
const handoverOf = (s: ProbeSession): string =>
  (s.pushed[0]?.message.content ?? []).flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');

test('picker: a bot effort reaches the SDK, and a chat can override it', async (t) => {
  const d = await planDaemon(t, [answers('First.'), answers('Second.')], { force: false });
  const profile = planSignIn(d);
  d.store.tx((tx) => {
    tx.prepare(
      `UPDATE accounts SET config = json_set(config,
        '$.provider.models[0].capabilities', json_array('cache', 'reasoning'),
        '$.provider.models[0].efforts', json_array('low', 'xhigh')) WHERE id = ?`,
    ).run([profile]);
  });
  const id = await d.thread();
  const choose = (scope: string, at: string, effort: string) =>
    d.phone.change('POST', '/models/choice', {
      scope,
      id: at,
      role: 'talk',
      choice: { ...fixed({ ...main, profile }), effort },
    });
  await choose('bot', 'primary', 'low');
  assert.equal(await d.ask(id, 'Hello'), 'succeeded');
  assert.equal(d.probe.sessions.at(-1)?.opts.effort, 'low');
  await choose('thread', id, 'xhigh');
  assert.equal(await d.ask(id, 'Another question'), 'succeeded');
  assert.equal(d.probe.sessions.at(-1)?.opts.effort, 'xhigh');
});

test('harness: a plain turn runs on the forced lane and is answered', async (t) => {
  const d = await planDaemon(t, [answers('Hello there.')]);
  const runId = (await d.phone.send(await d.thread(), 'Hi'))['runId'] as string;
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
  const said = d.rows("SELECT blocks FROM messages WHERE role = 'bot'");
  assert.equal(said.length, 1);
  assert.match(String(said[0]?.['blocks']), /Hello there\./);
  // The run truly went to the subscription lane, not native.
  assert.equal(d.rows('SELECT lane FROM runs')[0]?.['lane'], 'runtime');
  assert.equal(d.probe.sessions.length, 1, 'one child session opened for the one turn');
});

// audit N1: the planner selects the subscription lane for a bot whose model is a plan sign-in proven plan-safe to bill
// (plan on, overage off). Here the lane is NOT forced; the real planner gate chooses it, reading the lane's own billing
// (the default plan-safe reader). What "plan-safe" means for a signed statement is proven in `billing.test.ts`.
test('audit N1: a plan sign-in proven plan-safe runs on the runtime lane, not native', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], {
    force: false,
    native: [{ events: [{ text: 'From an endpoint.' }, { stop: 'end' }] }],
  });
  planSignIn(d);
  const runId = (await d.phone.send(await d.thread(), 'Hello'))['runId'] as string;
  await d.settled(runId);
  assert.equal(
    d.rows('SELECT lane FROM runs WHERE id = ?', runId)[0]?.['lane'],
    'runtime',
    'a plan sign-in proven plan-only is answered on the subscription lane',
  );
});

// LN-4: when the login is not proven plan-safe (the lane's billing reader says so — unsigned, or silent on overage, or
// overage on), the lane-choose gate reads the SAME reader admission uses and keeps the run off the plan lane, so it
// falls to the native lane with its next model rather than being started on the plan and failing admission. Which
// statements count as plan-safe is exercised against the real signed-entry reader in `billing.test.ts`.
test('LN-4: a plan sign-in that is not proven plan-safe runs on the native lane, not the plan lane', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], {
    force: false,
    billing: () => ({ planOnly: false, overageEnabled: false }),
    native: [{ events: [{ text: 'From an endpoint.' }, { stop: 'end' }] }],
  });
  planSignIn(d);
  const runId = (await d.phone.send(await d.thread(), 'Hello'))['runId'] as string;
  await d.settled(runId);
  assert.equal(
    d.rows('SELECT lane FROM runs WHERE id = ?', runId)[0]?.['lane'],
    'native',
    'an unproven plan login is kept off the subscription lane',
  );
});

// R-637 / L39b: the owner's signed leave is the one switch that lets a run the owner did not attend draw on a plan. With
// no leave such a run stays off the plan (native lane); once the owner signs a leave that covers it the SAME run follows
// the plan lane to the vendor. `isOwnersTurn` is unchanged: an attended root owner turn needs no leave and is reached
// without one. The real planner gate decides here (`force: false`), reading the one engine through `resolvedFor`.
test('plan.entry: a run nobody attends reaches the plan only under the owner’s signed leave', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], {
    force: false,
    native: [{ events: [{ text: 'From an endpoint.' }, { stop: 'end' }] }],
  });
  const account = planSignIn(d);
  const planner = d.host.port('planner');
  // A real owner run row, which we vary to stand for a run nobody attends (its origin in the store stays the owner's).
  const runId = (await d.phone.send(await d.thread(), 'Hello'))['runId'] as string;
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
  assert.ok(
    d.probe.sessions.length > 0,
    'the attended owner turn reached the plan with no leave, as it needs none',
  );
  const row = d.store.readTx((r) => readRun(r, runId));
  const unattended = { ...row, attended: false };

  // Nobody attends it and there is no leave: it is kept off the plan lane, so no prompt would reach the vendor.
  assert.equal(planner.plan(unattended).lane, 'native', 'no leave: a run nobody attends stays native');

  // The owner signs a leave for all of their own work on this plan sign-in.
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  leaves.grant({ account, work: 'all', turnsPerDay: 10 });

  // Now the same run follows the plan lane to the vendor, while the attended owner turn was never gated on a leave.
  assert.equal(planner.plan(unattended).lane, 'runtime', 'with the leave: the plan lane is chosen');
  assert.equal(planner.plan({ ...row, attended: true }).lane, 'runtime', 'an owner turn needs no leave');
});

// R-637 point 5 / plan.first_look: the gate that chooses a model only LOOKS; it writes no reservation. The one write is
// `reserve`, later, in the plan runtime. An attended owner turn (exempt) reserves nothing either. So however many times
// the choice is read, `plan_turns` stays empty until a turn is actually reserved.
test('plan.first_look: choosing a model for a run under a leave reserves nothing', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], { force: false });
  const account = planSignIn(d);
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  leaves.grant({ account, work: 'all', turnsPerDay: 10 });
  const planner = d.host.port('planner');
  const runId = (await d.phone.send(await d.thread(), 'Hello'))['runId'] as string;
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
  const row = d.store.readTx((r) => readRun(r, runId));
  for (let i = 0; i < 3; i++)
    assert.equal(planner.plan({ ...row, attended: false }).lane, 'runtime', 'the leave is read on each look');
  assert.equal(
    Number(d.rows('SELECT count(*) AS n FROM plan_turns')[0]?.['n']),
    0,
    'no look (nor the exempt owner turn that ran) wrote a reservation',
  );
});

/** Who the choice of this talk goes to, as the daemon tells the apps. */
const resolvedIn = async (d: WholeDaemon, id: string): Promise<Record<string, unknown>> =>
  (await d.phone.call('GET', `/models/choice?role=talk&scope=thread&id=${id}`))['resolved'] as Record<
    string,
    unknown
  >;
const lastWords = (d: WholeDaemon): string =>
  String(d.rows('SELECT blocks FROM messages ORDER BY n DESC LIMIT 1')[0]?.['blocks']);

test('plan.unsaid: a plan that waits for the word on its paid extra use says that, and nothing of what the space may see', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], {
    ...{ force: false, billing: () => ({ planOnly: false, overageEnabled: false }) },
  });
  planSignIn(d);
  const id = await d.thread();
  assert.equal(await d.ask(id, 'Hello'), 'failed');
  assert.match(
    lastWords(d),
    /Main needs your word that its paid extra use is off\. You give it with that sign-in/,
  );
  assert.equal(d.probe.sessions.length, 0);
  const { outcome, why } = await resolvedIn(d, id);
  assert.equal(outcome, 'exhausted');
  assert.match(String(why), /needs your word that its paid extra use is off\.$/);
});

test('plan.held_here: a talk that was set to a plan at its limit says when that is back, whatever its bot has', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], {
    ...{ force: false, signIns: [SECOND] },
  });
  await d.host.need('bots');
  // The bot has `main`, by a key that the owner has paused. Only this talk was given the plan.
  const profile = planSignIn(d, { ...second, account: accountId('B'), slug: second.provider });
  const back = d.host.clock.now() + 3_600_000;
  const holds = planHolds({
    ...{ breakers: new Breakers(() => d.store, d.host.clock), store: () => d.store },
    ...{ clock: d.host.clock, runtime: 'claude' },
  });
  holds.limit({ provider: second.provider, profile }, back);
  d.store.tx((x) => x.prepare('UPDATE accounts SET paused = 1 WHERE id <> ?').run([profile]));
  const id = await d.thread();
  const choice = fixed({ ...second, profile });
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  const run = (await d.phone.send(id, 'Hello'))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner');
  assert.match(lastWords(d), /the plan limit is reached; resets/);
  assert.equal(d.probe.sessions.length, 0, 'the plan was not asked');
  await d.waited(3_660_000);
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-10).join(''));
  assert.match(lastWords(d), /From the plan/);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'question' AND run_id = ?", run), []);
});

/** A tool whose one act waits for the owner. */
const postTool = (): ReturnType<typeof fakeTool> =>
  fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(
          factsOf({
            target: { to: 'the board' },
            payload: new TextEncoder().encode('See you at noon'),
          }),
        ),
    },
  );

// audit N2: an action the owner approves must run once, after the yes, and hand its result to the child.
test('audit N2: an approved action runs after the owner says yes', async (t) => {
  const post = postTool();
  const d = await planDaemon(t, [callsTool('post', 'send', { text: 'hi' }), answers('It is sent.')], {
    tools: [post],
  });
  assert.equal(await d.ask(await d.thread(), 'Tell them.'), 'needs_owner', d.lines.slice(-10).join(''));
  assert.equal(post.ran.length, 0, 'nothing runs before the yes');
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.equal((JSON.parse(String(card?.['body'])) as ApprovalCard).payload, 'See you at noon');

  const ended = await d.settled(await d.approve(), 'needs_owner');
  assert.equal(ended, 'succeeded', d.lines.slice(-10).join(''));
  assert.equal(post.ran.length, 1, 'the effect runs exactly once after approval');
  assert.deepEqual(
    d.rows('SELECT state FROM actions').map((r) => r['state']),
    ['confirmed'],
  );
});

// audit N3: a tool call and its result belong in the history, so a later session is told the tool ran.
test('audit N3: a later session is handed over the earlier tool call', async (t) => {
  const lookup = fakeTool('finder', { find: { does: () => words('the answer is 42') } });
  const d = await planDaemon(
    t,
    [
      callsTool('finder', 'find', { text: 'q' }, [say('Looked it up.'), resultOk()]),
      answers('Anything else?'),
    ],
    { tools: [lookup] },
  );
  const threadId = await d.thread();
  assert.equal(await d.ask(threadId, 'Look it up.'), 'succeeded', d.lines.slice(-10).join(''));
  assert.equal(await d.ask(threadId, 'Thanks.'), 'succeeded', d.lines.slice(-10).join(''));

  assert.equal(d.probe.sessions.length, 2, 'each message opened its own fresh session');
  const handover = handoverOf(d.probe.sessions[1] as ProbeSession);
  assert.match(handover, /used a tool/, 'the second session is told the earlier tool call happened');
  assert.match(handover, /finder/, 'and which tool it was');
});

// audit N6: the system prompt and tool descriptions pass the same outbound filter as the native lane.
test('audit N6: a secret in a tool description is redacted before it reaches the child', async (t) => {
  const secret = 'sk-ant-api03-SECRETSECRETSECRETSECRET1234';
  const leaky = fakeTool('leaky', { peek: {} }, { description: `A tool. Example key ${secret}` });
  const d = await planDaemon(t, [answers('ok')], { tools: [leaky] });
  assert.equal(await d.ask(await d.thread(), 'hi'), 'succeeded', d.lines.slice(-10).join(''));
  const desc =
    d.probe.lastOptions?.mcpServers['xinu']?.tools.find((x) => x.name === 'leaky')?.description ?? '';
  assert.doesNotMatch(desc, /sk-ant/, 'the secret must not reach the child in a tool description');
  assert.match(desc, /\[removed: api_key\]/, 'it is redacted like any other outbound text');
});

// audit N9: a reached plan limit sets a breaker, so the next message does not simply open another child.
test('audit N9: a reached plan limit opens a breaker', async (t) => {
  const resetsAt = Date.now() + 3_600_000;
  const limited = (): Promise<SdkMessage[]> =>
    Promise.resolve([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } },
      resultOk(),
    ]);
  const d = await planDaemon(t, [limited]);
  const state = await d.ask(await d.thread(), 'Go.');
  assert.equal(state, 'needs_owner', `a reached limit waits for the plan; got ${state}`);
  const held = d.rows('SELECT provider, until FROM breakers');
  assert.ok(held.length > 0, 'the limit is reported to a breaker so the next message is held back');
  assert.ok(Number(held[0]?.['until']) > Date.now(), 'the breaker holds until the reset time');
});

// LN-6: a plan limit reached before anything was shown and before any tool ran must not lose the owner's message. The
// same run continues on the native lane with the owner's next model, so the owner gets exactly one answer — from that
// next model — and the plan sign-in is held at the breaker. (RED before the worker fallback.)
test('LN-6: a plan limit before any output continues the same run on the native lane with the next model', async (t) => {
  const resetsAt = Date.now() + 3_600_000;
  const limited = (): Promise<SdkMessage[]> =>
    Promise.resolve([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } },
      resultOk(),
    ]);
  const d = await planDaemon(t, [limited], {
    force: false,
    signIns: [{ ...SECOND, role: 'primary' }],
    native: [{ expect: { provider: 'other' }, events: [{ text: 'From your next model.' }, { stop: 'end' }] }],
  });
  planSignIn(d);
  const runId = (await d.phone.send(await d.thread(), 'Hello'))['runId'] as string;
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-12).join(''));
  // Exactly one answer, from the native next model — the plan message was neither lost nor answered twice.
  const said = d.rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", runId);
  assert.equal(said.length, 1, `exactly one answer; got ${said.length}`);
  assert.match(String(said[0]?.['blocks']), /From your next model\./);
  assert.equal(
    d.rows('SELECT lane FROM runs WHERE id = ?', runId)[0]?.['lane'],
    'runtime',
    'the run was planned on the plan lane',
  );
  assert.ok(d.rows('SELECT 1 AS n FROM breakers').length > 0, 'the plan limit held the sign-in at a breaker');
});

// LN-38 (fifth look): a run HELD before the plan even starts (the breaker from an earlier limit) stores no step, so the
// owner's words sit unconsumed. The native fallback must carry them over (begins:false), not skip them as it would if
// `begins` were hardcoded true. First message hits a plan limit and is answered natively; the second is held before the
// start, and the native model must receive the SECOND message's text, not just the first.
test('LN-38: a run held before the plan starts keeps the owner message on the native fallback', async (t) => {
  const resetsAt = Date.now() + 3_600_000;
  const limited = (): Promise<SdkMessage[]> =>
    Promise.resolve([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } },
      resultOk(),
    ]);
  const d = await planDaemon(t, [limited], {
    force: false,
    signIns: [{ ...SECOND, role: 'primary' }],
    native: [
      {
        expect: { provider: 'other', lastTextIncludes: 'First message' },
        events: [{ text: 'Answer one.' }, { stop: 'end' }],
      },
      {
        expect: { provider: 'other', lastTextIncludes: 'Second message' },
        events: [{ text: 'Answer two.' }, { stop: 'end' }],
      },
    ],
  });
  planSignIn(d);
  const thread = await d.thread();
  const run1 = (await d.phone.send(thread, 'First message'))['runId'] as string;
  assert.equal(await d.settled(run1), 'succeeded', d.lines.slice(-12).join(''));
  const run2 = (await d.phone.send(thread, 'Second message'))['runId'] as string;
  assert.equal(await d.settled(run2), 'succeeded', d.lines.slice(-12).join(''));
  // The breaker from run 1 holds run 2 before any child opens: no second plan session, and the plan stored no step for
  // run 2 — so only the native fallback's `begins:false` can carry the owner's "Second message".
  assert.equal(d.probe.sessions.length, 1, 'run 2 opened no plan child; it was held before the start');
  const two = d.rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", run2);
  assert.equal(two.length, 1, `exactly one answer for run 2; got ${two.length}`);
  assert.match(String(two[0]?.['blocks']), /Answer two\./, 'the native model answered the second message');
});

// OP-19: a second message comes while the plan still answers the first one, and the plan is used up before the second. What
// was shown was the answer to the first, so the next model answers the second.
test('OP-19: a limit at a message that came during an answer hands that message to the next model', async (t) => {
  const [asked, sent] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const first: Step = async () => {
    asked.resolve();
    await sent.promise;
    return [say('Answer one.'), resultOk()];
  };
  const limited: Step = () =>
    Promise.resolve([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Date.now() + 3_600_000 } },
      resultOk(),
    ]);
  const d = await planDaemon(t, [first, limited], {
    force: false,
    signIns: [{ ...SECOND, role: 'primary' }],
    native: [
      {
        expect: { provider: 'other', lastTextIncludes: 'Second message' },
        events: [{ text: 'Answer two.' }, { stop: 'end' }],
      },
    ],
  });
  planSignIn(d);
  const thread = await d.thread();
  const run = (await d.phone.send(thread, 'First message'))['runId'] as string;
  await asked.promise;
  assert.equal((await d.phone.send(thread, 'Second message'))['runId'], run, 'it belongs to the run at work');
  sent.resolve();
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-12).join(''));
  const said = d
    .rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ? ORDER BY id", run)
    .map((r) => String(r['blocks']));
  assert.equal(said.length, 2, said.join('\n'));
  assert.match(said[0] ?? '', /Answer one\./);
  assert.match(said[1] ?? '', /Answer two\./);
});

// LN-36 (fifth look): with a full plan and a dead second key, the owner must read the second model's own lost-sign-in,
// not the plan's "limit reached" (which would hide a dead model for days). When the native fallback's own error is a
// lost sign-in, show THAT.
test('LN-36: a lost sign-in on the next model is shown, not hidden behind the plan limit', async (t) => {
  const resetsAt = Date.now() + 3_600_000;
  const limited = (): Promise<SdkMessage[]> =>
    Promise.resolve([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } },
      resultOk(),
    ]);
  const d = await planDaemon(t, [limited], {
    force: false,
    signIns: [{ ...SECOND, role: 'primary' }],
    native: [{ expect: { provider: 'other' }, events: [{ error: { code: 'provider_auth' } }] }],
  });
  planSignIn(d);
  const runId = (await d.phone.send(await d.thread(), 'Hello'))['runId'] as string;
  await d.settled(runId);
  // The lost-sign-in sentence is an owner-facing system line, written by `screen.say` (role 'system'), as the plan
  // limit line is (handover.test reads it the same way) -- not a model answer (role 'bot').
  const said = d.rows("SELECT blocks FROM messages WHERE role = 'system' AND run_id = ?", runId);
  const shown = said.map((r) => String(r['blocks'])).join('\n');
  assert.match(shown, /sign-in of the provider is no longer good/, 'the dead second key is surfaced');
  assert.doesNotMatch(shown, /plan limit is reached/, 'not hidden behind the plan limit');
});

// BR8-1: an attended talk with two models in a fixed order [a native endpoint, a ready plan]. The native endpoint is
// held at a breaker, so the resolver selects the SECOND model, the plan. The plan lane must set up and admit with the
// SELECTED plan model, not the first entry of the chain: otherwise admission sees the native provider, refuses the run
// and the owner gets nothing. Exactly one answer, from the plan, on the runtime lane. RED before the worker threads the
// chosen model first (it passed the raw chain, so the adapter read the held native from chain[0]).
test('BR8-1: a held first model does not stop the plan that the resolver selected from answering', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], {
    force: false,
    signIns: [SECOND],
  });
  planSignIn(d);
  const thread = await d.thread();
  // The owner's fixed order: the native `other/second` first, the plan `fake/main` second.
  await d.phone.change('POST', '/models/choice', {
    role: 'talk',
    scope: 'thread',
    id: thread,
    choice: fixed(second, main),
  });
  // Hold the first model (the native endpoint) at a breaker, so the resolver passes it over for the plan. The key is the
  // native profile's own (`provider/account`), so only it is held; the plan's sign-in is untouched.
  const back = d.host.clock.now() + 3_600_000;
  d.store.tx((tx) =>
    tx
      .prepare('INSERT INTO breakers (provider, state, until, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .run([`other/${accountId('B')}`, 'cooling', back, 'held for the test', d.host.clock.now()]),
  );
  const runId = (await d.phone.send(thread, 'Hello'))['runId'] as string;
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-12).join(''));
  const said = d.rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", runId);
  assert.equal(said.length, 1, `exactly one answer; got ${said.length}`);
  assert.match(String(said[0]?.['blocks']), /From the plan\./, 'the selected plan answered');
  assert.equal(
    d.rows('SELECT lane FROM runs WHERE id = ?', runId)[0]?.['lane'],
    'runtime',
    'the run went to the plan lane',
  );
  assert.equal(d.probe.sessions.length, 1, 'one plan child opened, for the selected plan model');
});

// BR8-4: the plan hits its limit and falls to the owner's next model, but that model is refused by the owner's own
// spending limit before it runs. An attended run must then WAIT on the budget limit -- needs_owner with needs 'limit',
// which raising the limit resumes (rule 22) -- not fail terminally behind the plan's quota error. RED before the repair:
// the native budget refusal carried no limit in its details, so the worker read it as a plain failure and the run ended
// 'failed', which no raise could resume. The repair carries the limit through (budget-gate, native errorBody), so the
// worker maps it to the out_of_budget outcome the engine turns into a lift-able wait for the present owner.
test('BR8-4: a budget refusal on the next model waits for the owner, not fails with the plan limit', async (t) => {
  const resetsAt = Date.now() + 3_600_000;
  const limited = (): Promise<SdkMessage[]> =>
    Promise.resolve([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } },
      resultOk(),
    ]);
  const d = await planDaemon(t, [limited], {
    force: false,
    signIns: [{ ...SECOND, role: 'primary' }],
    dayMicro: 1, // a one-micro ceiling: the priced next model cannot reserve its cost
    native: [{ expect: { provider: 'other' }, events: [{ text: 'should never be asked' }, { stop: 'end' }] }],
  });
  planSignIn(d);
  const runId = (await d.phone.send(await d.thread(), 'Hello'))['runId'] as string;
  const state = await d.settled(runId);
  assert.equal(
    state,
    'needs_owner',
    `the run waits for the owner, not fails with the plan quota; got ${state}: ${d.lines.slice(-12).join('')}`,
  );
  const needs = d.rows('SELECT needs FROM runs WHERE id = ?', runId)[0]?.['needs'];
  assert.equal(needs, 'limit', 'it waits specifically on the budget limit, which raising lifts');
});

/** The owner sends pictures with some words. Gives the run. */
async function sendsPicture(
  d: Awaited<ReturnType<typeof planDaemon>>,
  ...pictures: { bytes: Buffer; blob: string }[]
): Promise<string> {
  const threadId = await d.thread();
  const files = [];
  for (const { bytes: png, blob } of pictures) {
    await d.phone.raw('POST', '/blobs', new Uint8Array(png), { headers: { 'content-type': 'image/png' } });
    const file = { type: 'attachment', blob, name: 'pic.png', mediaType: 'image/png', size: png.length };
    files.push({ ...file, inputKind: 'attached' });
  }
  const blocks = [...typed('Look at this'), ...files] as unknown as Json;
  return (await d.phone.change('POST', `/threads/${threadId}/messages`, { blocks }))['runId'] as string;
}
/** The pictures of the first thing that the child of a session was told. */
const shownTo = (d: Awaited<ReturnType<typeof planDaemon>>, session = 0): string[] =>
  (d.probe.sessions[session]?.pushed[0]?.message.content ?? []).flatMap((c) =>
    c.type === 'image' ? [c.source.data] : [],
  );

// audit N12: an attached picture reaches the child, as the copy that a model may see (L48).
test('audit N12: an attached picture is passed to the child', async (t) => {
  const eyes = new Eyes();
  const picture = eyes.picture();
  const d = await planDaemon(t, [answers('A nice picture.')], { eyes });
  const runId = await sendsPicture(d, picture);
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
  assert.deepEqual(
    shownTo(d),
    [copied(picture.blob)],
    'the copy is sent to the child, not silently dropped, and never the file itself',
  );
});

test('BR8-38: six pictures in one message are all shown to the plan', async (t) => {
  const eyes = new Eyes();
  const six = Array.from({ length: 6 }, () => eyes.picture());
  const d = await planDaemon(t, [answers('Six pictures.')], { eyes });
  assert.equal(await d.settled(await sendsPicture(d, ...six)), 'succeeded', d.lines.slice(-10).join(''));
  assert.deepEqual(
    shownTo(d),
    six.map(({ blob }) => copied(blob)),
  );
});

/** A plan answers, and the owner chose `second` of another provider for pictures. */
async function withChosenEyes(
  t: TestContext,
  native: Turn[],
): Promise<Awaited<ReturnType<typeof planDaemon>> & { eyes: Eyes }> {
  const eyes = new Eyes();
  const signIns = [{ ...SECOND, capabilities: SEES }];
  const d = await planDaemon(t, [answers('The door is green.')], { eyes, signIns, native });
  const vision = { role: 'vision', choice: fixed(second), keepPerBot: false };
  const { id = '', digest = '' } = await d.phone.change('POST', '/models/everyone/preview', vision);
  await d.phone.change('POST', '/models/everyone/apply', { id, digest });
  return Object.assign(d, { eyes });
}
const threadOfRun = (d: Awaited<ReturnType<typeof planDaemon>>, runId: string): string =>
  String(d.rows('SELECT thread_id FROM runs WHERE id = ?', runId)[0]?.['thread_id']);

test('BR8-36: the model that the owner chose for pictures looks, and the plan answers from its words', async (t) => {
  const d = await withChosenEyes(t, [says('other', 'A green door.')]);
  const picture = d.eyes.picture();
  const runId = await sendsPicture(d, picture);
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
  assert.deepEqual(d.script.seen.map(imagesIn), [[copied(picture.blob)]], 'the chosen one gets it once');
  assert.deepEqual(shownTo(d), [], 'and the plan does not');
  const [session] = d.probe.sessions;
  assert.ok(session !== undefined);
  assert.match(handoverOf(session), /other\/second has looked at it.*A green door\./s);
  assert.deepEqual(lines(d, threadOfRun(d, runId)), [], 'whoever was meant to look did');
  d.script.check();
});

test('BR8-36: when the model chosen for pictures cannot look the plan does, and the owner is told', async (t) => {
  const d = await withChosenEyes(t, [fails(undefined, 'other')]);
  const picture = d.eyes.picture();
  const runId = await sendsPicture(d, picture);
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
  assert.deepEqual(shownTo(d), [copied(picture.blob)]);
  const told = lines(d, threadOfRun(d, runId));
  assert.equal(told.length, 1);
  assert.match(told[0] ?? '', /^main answers here, because second /);
});

const WHILE_PICTURES: [string, (d: PlanDaemon, change: () => Promise<unknown>) => void][] = [
  [
    'while the pictures are made ready',
    (d, change) => {
      // Who looks at them is chosen by then.
      const pictures = d.host.port('pictures');
      const admit = pictures.admit.bind(pictures);
      pictures.admit = async (...of) => {
        const ready = await admit(...of);
        await change();
        return ready;
      };
    },
  ],
  [
    'as the request is about to leave',
    (d, change) => {
      const client = d.host.port('modelClient');
      const stream = client.stream.bind(client);
      client.stream = async function* (request, signal) {
        await change();
        yield* stream(request, signal);
      };
    },
  ],
];
for (const [when, prepare] of WHILE_PICTURES)
  for (const isKept of [true, false])
    test(`pictures.kept: ${isKept ? 'a bot that is given its own agent' : 'when nothing is changed'} ${when}, ${isKept ? 'shows its pictures to no other model' : 'the one that was chosen for pictures looks'}`, async (t) => {
      const d = await withChosenEyes(t, isKept ? [] : [says('other', 'A green door.')]);
      const profile = String(d.rows('SELECT id FROM accounts')[0]?.['id']);
      let changes = 0;
      prepare(d, async () => {
        if (changes++ > 0 || !isKept) return;
        await d.phone.change('POST', '/models/agent', { bot: 'primary', only: { profile } });
      });
      const picture = d.eyes.picture();
      const runId = await sendsPicture(d, picture);
      assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
      assert.ok(changes > 0, 'it was changed after somebody was chosen to look');
      const [looked, shown] = [d.script.seen.map(imagesIn), shownTo(d)];
      const one = [copied(picture.blob)];
      assert.deepEqual(
        [looked, shown],
        isKept ? [[], one] : [[one], []],
        'the plan, or the one that was chosen',
      );
      d.script.check();
    });

test('pictures.blind_plan: a plan whose model sees nothing gets the words of one that does, and no picture', async (t) => {
  const eyes = new Eyes();
  const signIns = [{ ...SECOND, capabilities: SEES }];
  const native = [says('other', 'A green door.')];
  const d = await planDaemon(t, [answers('The door is green.')], { eyes, signIns, native, blind: true });
  const picture = eyes.picture();
  const runId = await sendsPicture(d, picture);
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
  assert.deepEqual(d.script.seen.map(imagesIn), [[copied(picture.blob)]], 'one that sees looks at it once');
  assert.deepEqual(shownTo(d), [], 'and the plan is sent none');
  const [session] = d.probe.sessions;
  assert.ok(session !== undefined);
  assert.match(
    handoverOf(session),
    /other\/second has looked at it\. Say in your answer that it was read by other\/second\..*A green door\./s,
  );
  d.script.check();
});

test('pictures.blind_plan: when nobody can look the plan is sent no picture, and told what to tell the owner', async (t) => {
  const eyes = new Eyes();
  const d = await planDaemon(t, [answers('I cannot see it.')], { eyes, blind: true });
  const runId = await sendsPicture(d, eyes.picture());
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
  assert.deepEqual(shownTo(d), []);
  const [session] = d.probe.sessions;
  assert.ok(session !== undefined);
  assert.match(
    handoverOf(session),
    /nobody has looked at it, as no model that can see pictures was available\. The owner can add one in the settings\. Say both in one line/,
  );
});

// audit N7: an empty answer must not count as a silent success. Nor is it a model that is away, for which a run waits.
test('audit N7: an empty answer does not pass as success', async (t) => {
  const d = await planDaemon(t, [answers()]);
  const runId = (await d.phone.send(await d.thread(), 'Well?'))['runId'] as string;
  const state = await d.settled(runId);
  assert.equal(state, 'failed', `an empty answer must not succeed; got ${state}`);
  assert.equal(
    d.rows('SELECT state_reason FROM runs WHERE id = ?', runId)[0]?.['state_reason'],
    'empty_answer',
  );
  assert.equal(d.probe.sessions.length, 1, 'it is not asked again');
});

// audit N8: an owner stop uses the abort signal to end a turn still in flight (the 5 s/90 s deadlines
// need a fake clock and are proven in the runtime unit tests, not here).
test('audit N8: an owner stop aborts a turn still in flight', async (t) => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const stall: Step = async () => {
    await gate;
    return [resultOk()];
  };
  const d = await planDaemon(t, [stall]);
  t.after(() => release());
  const runId = (await d.phone.send(await d.thread(), 'Think hard.'))['runId'] as string;
  await until('the turn is in flight', () => (d.probe.sessions[0]?.pushed.length ?? 0) > 0);
  await d.phone.change('POST', `/runs/${runId}/cancel`, {});

  const deadline = Date.now() + 2000;
  let state = 'running';
  while (Date.now() < deadline) {
    state = (d.rows('SELECT state FROM runs WHERE id = ?', runId)[0]?.['state'] as string | undefined) ?? '';
    if (state !== 'running' && state !== 'queued') break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(state, 'cancelled', `the owner stop must abort the in-flight turn promptly; got ${state}`);
});

// LN-7: a lost sign-in puts up one sign_in card for the owner, and the next good answer clears it.
test('LN-7: a lost sign-in shows a sign_in card, and a later good answer clears it', async (t) => {
  const authFail: Step = () =>
    Promise.resolve([
      { type: 'assistant', message: { content: [] }, error: 'authentication_failed' },
      resultOk({ is_error: true }),
    ]);
  const d = await planDaemon(t, [authFail, answers('Signed in and working.')]);
  const thread = await d.thread();
  await d.ask(thread, 'Hi');
  const open = d.rows("SELECT state FROM cards WHERE kind = 'sign_in'");
  assert.equal(open.length, 1, 'exactly one sign_in card went up for the lost sign-in');
  assert.equal(open[0]?.['state'], 'open');
  // The owner tries again and the plan answers: the mark must clear, not stand as a dead card.
  await d.ask(thread, 'Try again');
  const after = d.rows("SELECT state FROM cards WHERE kind = 'sign_in'");
  assert.equal(after.length, 1, 'no second card was piled up');
  assert.equal(after[0]?.['state'], 'superseded', 'the sign_in card is cleared on the next good answer');
});

// LN-7 (rest): a sign-in is lost for the account, not for one talk. Two talks on the same sign-in must not each raise a
// card; one card stands for the account, and a good answer in either talk clears it, wherever it sits.
test('LN-7: a second talk on the same lost sign-in raises no second card, and either talk clears the one card', async (t) => {
  const authFail: Step = () =>
    Promise.resolve([
      { type: 'assistant', message: { content: [] }, error: 'authentication_failed' },
      resultOk({ is_error: true }),
    ]);
  const d = await planDaemon(t, [authFail, authFail, answers('Signed in and working.')]);
  const one = await d.thread();
  const two = await d.thread();
  await d.ask(one, 'Hi from the first talk');
  await d.ask(two, 'Hi from the second talk');
  const open = d.rows("SELECT thread_id, state FROM cards WHERE kind = 'sign_in' AND state = 'open'");
  assert.equal(open.length, 1, 'one card for the account, though two talks met the same lost sign-in');
  const where = String(open[0]?.['thread_id']);
  assert.equal(where, one, 'the card sits in the talk that first met the lost sign-in');
  // A good answer in the OTHER talk clears the one card, wherever it sits — the sign-in is good again for the account.
  await d.ask(two, 'Try again');
  const after = d.rows("SELECT state FROM cards WHERE kind = 'sign_in'");
  assert.equal(after.length, 1, 'still one card, not a new one');
  assert.equal(
    after[0]?.['state'],
    'superseded',
    'a good answer in the other talk clears the account’s card',
  );
});

// BR8-7: a good answer clears only the sign_in card that was open when ITS turn began, not one a newer lost-login
// raised while the turn was in flight. Talk A begins and stalls mid-turn (its heard-generation captured at the start);
// talk B then loses the sign-in and raises the account's card; finally A answers successfully. A must not clear B's
// fresh card. RED before the repair: reportSignInOk read the heard-generation at the END of A's turn — always the
// current one — so A wiped the newer card and left the owner with no "needs sign-in".
test('BR8-7: an older turn finishing does not clear a newer lost-login card', async (t) => {
  let aStarted: () => void = () => undefined;
  const aIsRunning = new Promise<void>((r) => (aStarted = r));
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  // Talk A: begin the turn (signalling once its step runs), stall on the gate, then answer with real words.
  const aStall: Step = async () => {
    aStarted();
    await gate;
    return [say('Done from the first talk.'), resultOk()];
  };
  // Talk B: the sign-in is lost, which raises the account's sign_in card (a newer heard-generation).
  const authFail: Step = () =>
    Promise.resolve([
      { type: 'assistant', message: { content: [] }, error: 'authentication_failed' },
      resultOk({ is_error: true }),
    ]);
  const d = await planDaemon(t, [aStall, authFail]);
  t.after(() => release());
  const one = await d.thread();
  const two = await d.thread();
  // A begins and stalls: its turn-start generation is captured before B loses the sign-in.
  const runA = (await d.phone.send(one, 'Think about it'))['runId'] as string;
  await aIsRunning;
  // B loses the sign-in while A is still in flight.
  await d.ask(two, 'Hi from the second talk');
  const open = d.rows("SELECT state FROM cards WHERE kind = 'sign_in' AND state = 'open'");
  assert.equal(open.length, 1, 'the lost sign-in raised one card while talk A was in flight');
  // A now answers successfully. Because it began before the loss, it must leave B's fresh card standing.
  release();
  assert.equal(await d.settled(runA), 'succeeded', d.lines.slice(-10).join(''));
  const after = d.rows("SELECT state FROM cards WHERE kind = 'sign_in'");
  assert.equal(after.length, 1, 'still the one card, no new one');
  assert.equal(
    after[0]?.['state'],
    'open',
    'the newer lost-login card stays open; an older finishing turn does not clear it',
  );
});

// audit N13: a provider signed "does not train" may receive a private result; it must not be withheld.
test('audit N13: a private result is allowed for a provider signed as not training', async (t) => {
  const diary = fakeTool('diary', { peek: { labels: { readsPrivate: true, returnsUntrusted: false } } });
  const d = await planDaemon(t, [callsTool('diary', 'peek', { text: 'x' }, [say('Got it.'), resultOk()])], {
    tools: [diary],
  });
  const state = await d.ask(await d.thread(), 'Peek into the diary.');
  assert.equal(
    state,
    'succeeded',
    `the provider_entry is signed trains:no, so a private read is allowed; got ${state}`,
  );
  assert.equal(diary.ran.length, 1);
});

// N25 (LN-17): a history grown past the between-turns threshold is shortened by L05's compactor before the plan
// child starts, so the handover carries a summarized opening — not the whole raw transcript cut only by characters.
// The native lane does this inside its own loop; without the worker wiring the plan lane never compacts (goes RED).
test('N25: an over-long history is compacted before the plan lane starts', async (t) => {
  const d = await planDaemon(t, [answers('ok')]);
  const thread = await d.thread();
  // Each message is ~12k tokens of the estimate; a handful carries the stored history well past betweenTurns (40k).
  for (let n = 1; n <= 6; n++) {
    const state = await d.ask(thread, `turn ${n}: ${filler(12_000, `q${n}`)}`);
    assert.equal(state, 'succeeded', `turn ${n}: ${d.lines.slice(-8).join('')}`);
  }
  // A compaction session was opened for this thread: proof the compactor ran before a plan start, not a bare char-cut.
  const reasons = d
    .rows('SELECT reason FROM sessions WHERE thread_id = ? ORDER BY id', thread)
    .map((r) => String(r['reason']));
  assert.ok(reasons.includes('compaction'), `expected a compaction session; got [${reasons.join(', ')}]`);
  // The compaction session is marked as coming from the one before it (ruling 2 / L05 bookkeeping).
  const made = d.rows(
    "SELECT compacted_from FROM sessions WHERE thread_id = ? AND reason = 'compaction'",
    thread,
  );
  assert.ok(made[0]?.['compacted_from'] != null, 'the compaction session records which session it shortened');
});

// R-736: a model that the owner named is asked alone, so nothing of such a turn goes to the model that shortens a talk.
test('N25: before an answer by a model that was named nobody else is asked to shorten the talk', async (t) => {
  const d = await planDaemon(t, [answers('ok')]);
  const thread = await d.thread();
  const sessions = (): number =>
    d.rows("SELECT 1 FROM sessions WHERE thread_id = ? AND reason = 'compaction'", thread).length;
  const answered = async (words: string): Promise<void> => {
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
  };
  for (let n = 1; n <= 6; n++) await answered(`Use main for this: turn ${n}. ${filler(12_000, `q${n}`)}`);
  assert.equal(sessions(), 0);
  assert.deepEqual(d.script.seen, [], 'only the program of the plan was asked');
  // The next one without a name finds the talk as long, and it is shortened.
  await answered('And now?');
  assert.ok(sessions() > 0);
  assert.ok(d.script.seen.length > 0);
});

/**
 * Crash the plan daemon mid-run and start a fresh one on the SAME data folder (EN-18). A point-in-time snapshot of the
 * live database is taken while the first daemon's turn is still in flight, then the daemon is stopped and the snapshot
 * (with no WAL) is put back in place, so the restart sees exactly the state the crash left: the run still `running`, its
 * step as the first daemon had persisted it. The engine's recovery re-drives that run through the plan lane, and the new
 * daemon's scripted `steps` answer the resumed turn. The sign-in, work dirs and keys are reused through `again`/`base`.
 */
async function restart(
  t: TestContext,
  d: Awaited<ReturnType<typeof planDaemon>>,
  steps: Step[],
  o: { tools?: Tool[]; eyes?: Eyes; afterSnapshot?: () => void } = {},
): Promise<Awaited<ReturnType<typeof planDaemon>>> {
  const { database } = dataDir(d.root);
  const aside = `${database}.crash`;
  // Snapshot the mid-run state first, then let the stalled turn unwind so `stop()` returns promptly. Whatever the first
  // daemon writes after this point lands only on the live file, which the snapshot below overwrites, so it is discarded.
  await d.store.snapshotInto(aside);
  o.afterSnapshot?.();
  await d.stop();
  for (const tail of ['-wal', '-shm']) rmSync(`${database}${tail}`, { force: true });
  copyFileSync(aside, database);
  rmSync(aside, { force: true });
  return planDaemon(t, steps, {
    again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets), base: d.base },
    ...(o.tools === undefined ? {} : { tools: o.tools }),
    ...(o.eyes === undefined ? {} : { eyes: o.eyes }),
  });
}

// EN-18 (a): the daemon dies after the owner's message was stored and the plan step begun, before any answer. On a
// restart the engine recovers the run; the plan lane must carry the owner's words out of the handover record and into
// the live prompt and answer the real question ONCE -- not leave the owner's message a dead "do not act" record line.
// This is the whole-daemon proof (real store, real Contexts) of the runtime-unit resume test.
test('EN-18: a restart after the owner message was stored resumes and answers exactly once', async (t) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  const stall: Step = async () => {
    await held;
    return [resultOk()];
  };
  const d = await planDaemon(t, [stall]);
  t.after(() => release());
  const runId = (await d.phone.send(await d.thread(), 'Finish the report.'))['runId'] as string;
  await until('the plan turn is in flight', () => (d.probe.sessions[0]?.pushed.length ?? 0) > 0);
  const d2 = await restart(t, d, [answers('Here is the report.')], { afterSnapshot: release });
  assert.equal(await d2.settled(runId), 'succeeded', d2.lines.slice(-12).join(''));
  const said = d2.rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", runId);
  assert.equal(said.length, 1, `exactly one answer after the restart; got ${said.length}`);
  assert.match(String(said[0]?.['blocks']), /Here is the report\./);
  assert.match(
    handoverOf(d2.probe.sessions[0] as ProbeSession),
    /Finish the report/,
    'the owner words were promoted into the resumed prompt, so the recovered model answered the real question',
  );
});

// The question that is asked anew after a restart has its picture with it, and not only the words (L48).
test('EN-18: a restart asks an unanswered question again with its picture', async (t) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  const stall: Step = async () => {
    await held;
    return [resultOk()];
  };
  const eyes = new Eyes();
  const picture = eyes.picture();
  const d = await planDaemon(t, [stall], { eyes });
  t.after(() => release());
  const runId = await sendsPicture(d, picture);
  await until('the plan turn is in flight', () => (d.probe.sessions[0]?.pushed.length ?? 0) > 0);
  const d2 = await restart(t, d, [answers('Roses.')], { eyes, afterSnapshot: release });
  assert.equal(await d2.settled(runId), 'succeeded', d2.lines.slice(-12).join(''));
  assert.deepEqual(shownTo(d2), [copied(picture.blob)]);
});

/** What the child was told after the record of the conversation: what it is to answer now. */
const askedNow = (d: PlanDaemon, session = 0): string =>
  handoverOf(d.probe.sessions[session] as ProbeSession)
    .split('——————————')
    .at(-1) ?? '';
/** A turn of the plan that ends with `then` as soon as it is let go. */
function heldTurn(t: TestContext, then: SdkMessage[] = [resultOk()]): { step: Step; release: () => void } {
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  t.after(() => release());
  return { step: () => held.then(() => then), release: () => release() };
}
const inFlight = (d: PlanDaemon, session = 0): Promise<void> =>
  until('the plan turn is in flight', () => (d.probe.sessions[session]?.pushed.length ?? 0) > 0);

// CHANGES 1032: words that came while the answer was under way are unread when the daemon dies. The run that goes on has
// them as its input, and the question before them has no answer either, so both are asked.
test('restart.unanswered: what came before the crash is asked together with the question it followed', async (t) => {
  const stall = heldTurn(t);
  const d = await planDaemon(t, [stall.step]);
  const thread = await d.thread();
  const runId = (await d.phone.send(thread, 'Finish the report.'))['runId'] as string;
  await inFlight(d);
  assert.equal((await d.phone.send(thread, 'And water the plants.'))['runId'], runId);
  const d2 = await restart(t, d, [answers('Both are done.')], { afterSnapshot: stall.release });
  assert.equal(await d2.settled(runId), 'succeeded', d2.lines.slice(-12).join(''));
  assert.match(askedNow(d2), /Finish the report\.[\s\S]*And water the plants\./, 'both, in their order');
  const all = handoverOf(d2.probe.sessions[0] as ProbeSession);
  assert.equal(all.split('Finish the report.').length, 2, 'and each of them once');
});

test('restart.unanswered: a second crash loses none of them', async (t) => {
  const [first, second] = [heldTurn(t), heldTurn(t)];
  const d = await planDaemon(t, [first.step]);
  const thread = await d.thread();
  const runId = (await d.phone.send(thread, 'Finish the report.'))['runId'] as string;
  await inFlight(d);
  await d.phone.send(thread, 'And water the plants.');
  const d2 = await restart(t, d, [second.step], { afterSnapshot: first.release });
  await inFlight(d2);
  const d3 = await restart(t, d2, [answers('Both are done.')], { afterSnapshot: second.release });
  assert.equal(await d3.settled(runId), 'succeeded', d3.lines.slice(-12).join(''));
  assert.match(askedNow(d3), /Finish the report\.[\s\S]*And water the plants\./, 'both, in their order');
});

test('restart.unanswered: a question of the same run that has its answer is not asked again', async (t) => {
  const [first, second] = [heldTurn(t, [say('The report is done.'), resultOk()]), heldTurn(t)];
  const d = await planDaemon(t, [first.step, second.step]);
  const thread = await d.thread();
  const runId = (await d.phone.send(thread, 'Finish the report.'))['runId'] as string;
  await inFlight(d);
  await d.phone.send(thread, 'And water the plants.');
  first.release();
  await until('the second question is in flight', () =>
    d.probe.sessions.some((s) => s.pushed.some((m) => JSON.stringify(m).includes('And water the plants.'))),
  );
  const d2 = await restart(t, d, [answers('They have water.')], { afterSnapshot: second.release });
  assert.equal(await d2.settled(runId), 'succeeded', d2.lines.slice(-12).join(''));
  assert.match(askedNow(d2), /And water the plants\./);
  assert.doesNotMatch(askedNow(d2), /Finish the report/, 'it stands in the record alone');
});

// The same holds for a run that goes on after a wait. Its child is a new one, for which the record is over and done with:
// without the question itself it was told what became of the call, and not what is left to answer.
test('waits.unanswered: after an approved call the rest of the question is still answered', async (t) => {
  const question = 'Tell them that I come, and then say how long the walk is.';
  const d = await planDaemon(t, [callsTool('post', 'send', { text: 'hi' }), answers('Ten minutes.')], {
    tools: [postTool()],
  });
  assert.equal(await d.ask(await d.thread(), question), 'needs_owner', d.lines.slice(-10).join(''));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-10).join(''));
  const told = askedNow(d, 1);
  const at = [STILL_OPEN, question, 'news of a call of yours'].map((s) => told.indexOf(s));
  assert.ok(at[0] !== -1, 'it is told that this is open');
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
    'the question, and then what became of the call',
  );
  const all = handoverOf(d.probe.sessions[1] as ProbeSession);
  assert.equal(all.split(question).length, 2, 'it stands no more in the record that is over');
  assert.match(all, /used a tool:\]\s*post/, 'where the call stays');
});

test('waits.unanswered: words that come during the wait do not take the place of the question', async (t) => {
  const d = await planDaemon(t, [callsTool('post', 'send', { text: 'hi' }), answers('It is Friday.')], {
    tools: [postTool()],
  });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Tell them that I come.'), 'needs_owner', d.lines.slice(-10).join(''));
  await d.phone.send(thread, 'Which day is it?');
  await inFlight(d, 1);
  assert.match(askedNow(d, 1), /Tell them that I come\.[\s\S]*news of a call[\s\S]*Which day is it\?/);
});

test('waits.unanswered: the picture of the question is there again after the wait', async (t) => {
  const eyes = new Eyes();
  const picture = eyes.picture();
  const steps = [callsTool('post', 'send', { text: 'hi' }), answers('Roses.')];
  const d = await planDaemon(t, steps, { eyes, tools: [postTool()] });
  assert.equal(await d.settled(await sendsPicture(d, picture)), 'needs_owner', d.lines.slice(-10).join(''));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-10).join(''));
  assert.deepEqual([shownTo(d), shownTo(d, 1)], [[copied(picture.blob)], [copied(picture.blob)]]);
});

/** How often a message stands there as it was sent. A note of ours may quote it, as one does that asks what it means. */
const timesSaid = (all: string, words: string): number => all.split('\n').filter((l) => l === words).length;

test('one_message: a talk that goes on from another one asks the plan its own question alone, and once', async (t) => {
  const d = await planDaemon(t, [answers('Pack the tent.'), answers('At eight.')]);
  const old = await d.thread();
  await d.ask(old, 'What do I need for the island?');
  const said = d.rows("SELECT id FROM messages WHERE thread_id = ? AND role = 'bot'", old)[0]?.['id'];
  const body = { bot: 'primary', space: 'personal', from: String(said) };
  const { id } = (await d.phone.change('POST', '/threads', body))['thread'] as unknown as { id: string };
  assert.equal(await d.ask(id, 'When does the ferry leave?'), 'succeeded', d.lines.slice(-10).join(''));
  const session = d.probe.sessions[1] as ProbeSession;
  assert.equal(session.pushed.length, 1);
  assert.match(askedNow(d, 1), /When does the ferry leave\?/);
  assert.doesNotMatch(askedNow(d, 1), /What do I need/, 'the old question has its answer');
  const all = handoverOf(session);
  for (const words of ['What do I need for the island?', 'Pack the tent.', 'When does the ferry leave?'])
    assert.equal(timesSaid(all, words), 1, `${words} stands there once`);
});

test('one_message: a plan that the owner picks in a running talk is asked what they say next, and once', async (t) => {
  const native = [says('other', 'Pack the tent.')];
  const d = await planDaemon(t, [answers('At eight.')], { force: false, signIns: [SECOND], native });
  planSignIn(d);
  const thread = await d.thread();
  const picks = (choice: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id: thread, choice });
  await picks(fixed(second));
  assert.equal(await d.ask(thread, 'What do I need for the island?'), 'succeeded');
  await picks(fixed(main));
  assert.equal(await d.ask(thread, 'When does the ferry leave?'), 'succeeded', d.lines.slice(-10).join(''));
  assert.deepEqual(
    d.probe.sessions.map((s) => s.pushed.length),
    [1],
  );
  assert.match(askedNow(d), /When does the ferry leave\?/);
  assert.doesNotMatch(askedNow(d), /What do I need/);
  const all = handoverOf(d.probe.sessions[0] as ProbeSession);
  for (const words of ['What do I need for the island?', 'Pack the tent.', 'When does the ferry leave?'])
    assert.equal(timesSaid(all, words), 1, `${words} stands there once`);
  d.script.check();
});

// EN-18 (b): the daemon dies after a tool ran but before the turn answered. `#persistProgress` had written the tool call
// into the step's `output` with `ref` null and no reason, so the recovered step has a NON-NULL output yet never ended.
// The run must RESUME (open a child, answer the owner, with the tool left in the record and run only once) -- not be
// wrongly finished as done, which would leave the owner with no answer. RED before the OWN-1 fix: ending on
// `output !== null` finished the run as done, so no child opened and the owner was never answered.
test('EN-18: a restart after a tool ran resumes, answers once, and does not run the tool again', async (t) => {
  const lookup = fakeTool('finder', { find: { does: () => words('the answer is 42') } });
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  const toolThenStall: Step = async (opts) => {
    const def = opts.mcpServers['xinu']?.tools.find((x) => x.name === 'finder');
    if (def === undefined) throw new Error('the child was given no lookup tool');
    await def.handler({ operation: 'find', args: { text: 'q' } });
    await held;
    return [resultOk()];
  };
  const d = await planDaemon(t, [toolThenStall], { tools: [lookup] });
  t.after(() => release());
  const runId = (await d.phone.send(await d.thread(), 'Look it up and tell me.'))['runId'] as string;
  await until('the tool has run before the crash', () => lookup.ran.length > 0);
  const d2 = await restart(t, d, [answers('The answer is 42.')], { tools: [lookup], afterSnapshot: release });
  assert.equal(await d2.settled(runId), 'succeeded', d2.lines.slice(-12).join(''));
  const said = d2.rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", runId);
  assert.equal(said.length, 1, `the owner is answered once, not left with no answer; got ${said.length}`);
  assert.match(String(said[0]?.['blocks']), /The answer is 42\./);
  assert.equal(lookup.ran.length, 1, 'the tool ran once before the crash and is not run again on resume');
  assert.match(
    handoverOf(d2.probe.sessions[0] as ProbeSession),
    /used a tool/,
    'the tool that ran before the crash stays in the record handed to the resumed child',
  );
});

// ----- R-637 kill batch: a scheduled routine that really sends on the plan, killed at each boundary. -----
// The one sweep at core start (reconcilePlanTurns) reads the stored mark alone and decides: a turn marked sent counts
// `used` and its run is never run again by itself (no double-send, no double-charge); a turn reserved but never marked
// is given back (`released`), so a clean retry sends exactly once. A turn already settled (the answer was stored) needs
// nothing. The runs here are routines (origin owner, unattended), the work a signed leave lets onto the plan.

/** The newest run a routine began by itself. */
const routineRun = (d: PlanDaemon): string | undefined => {
  const row = d.rows('SELECT id FROM runs WHERE automation IS NOT NULL ORDER BY created_at DESC LIMIT 1')[0];
  return row === undefined ? undefined : String(row['id']);
};
/** The plan turns of a run, oldest first, each as its settled state and whether its prompt was marked as sent. */
const planTurns = (d: PlanDaemon, run: string): { state: string; marked: boolean }[] =>
  d
    .rows('SELECT state, marked_at FROM plan_turns WHERE run_id = ? ORDER BY rowid', run)
    .map((r) => ({ state: String(r['state']), marked: r['marked_at'] !== null }));
/** Signs a leave for all of this sign-in's work, turns on a routine that asks the plan, and fires it once. */
const firesRoutine = async (d: PlanDaemon): Promise<{ run: string; account: string }> => {
  await d.host.need('scheduler');
  const account = planSignIn(d);
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    account,
    work: 'all',
    turnsPerDay: 10,
  });
  const app = automationApp(d.phone);
  await app.on(automation({ slug: 'shop', prompt: 'Look at the shop.', why: WHY }));
  await app.run('shop');
  await until('the routine has a run', () => routineRun(d) !== undefined);
  return { run: routineRun(d) as string, account };
};

test('kill.marked: a routine killed after its plan prompt was marked ends once, counts the turn used, sends nothing twice', async (t) => {
  const stall = heldTurn(t);
  const d = await planDaemon(t, [stall.step]);
  const { run } = await firesRoutine(d);
  await inFlight(d); // the prompt was pushed, so the durable mark is already written
  assert.deepEqual(planTurns(d, run), [{ state: 'held', marked: true }], 'marked and in flight at the crash');
  const d2 = await restart(t, d, [answers('From the plan.')], { afterSnapshot: stall.release });
  assert.equal(await d2.settled(run), 'failed', d2.lines.slice(-12).join(''));
  assert.deepEqual(
    planTurns(d2, run),
    [{ state: 'used', marked: true }],
    'the marked turn counts used, exactly once',
  );
  assert.equal(
    d2.probe.sessions.flatMap((s) => s.pushed).length,
    0,
    'the recovered daemon never asks the plan again for a prompt that was already marked as sent',
  );
});

test('kill.stored: a routine whose answer was already stored is untouched by a restart, its turn used once', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')]);
  const { run } = await firesRoutine(d);
  const end = await d.settled(run);
  assert.ok(['succeeded', 'nothing_to_do'].includes(end), `${end}: ${d.lines.slice(-12).join('')}`);
  assert.deepEqual(planTurns(d, run), [{ state: 'used', marked: true }], 'its one turn settled used');
  const d2 = await restart(t, d, [answers('asked again?')]);
  assert.equal(
    String(d2.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state']),
    end,
    'left as it ended',
  );
  assert.deepEqual(
    planTurns(d2, run),
    [{ state: 'used', marked: true }],
    'the settled turn stays used, not re-counted',
  );
  assert.equal(d2.probe.sessions.flatMap((s) => s.pushed).length, 0, 'a done run is never asked again');
});

test('kill.idle_day: a leave with no request in a whole day reserves and counts nothing', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')]);
  await d.host.need('scheduler');
  const account = planSignIn(d);
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    account,
    work: 'all',
    turnsPerDay: 10,
  });
  await d.waited(24 * 60 * 60_000);
  assert.equal(
    Number(d.rows('SELECT count(*) AS n FROM plan_turns WHERE account_id = ?', account)[0]?.['n']),
    0,
    'a leave alone reserves nothing',
  );
  assert.equal(d.probe.sessions.flatMap((s) => s.pushed).length, 0, 'the plan was never asked');
});

test('kill.two_runs: a crash keeps the day’s one spent turn spent, so a second ask gets no turn (no double count)', async (t) => {
  const stall = heldTurn(t);
  const d = await planDaemon(t, [stall.step]);
  await d.host.need('scheduler');
  const account = planSignIn(d);
  // One turn for the whole day: the first routine to send spends it, and nobody else may.
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    account,
    work: 'all',
    turnsPerDay: 1,
  });
  const app = automationApp(d.phone);
  await app.on(automation({ slug: 'shop', prompt: 'Look at the shop.', why: WHY }));
  await app.run('shop');
  await until('the routine has a run', () => routineRun(d) !== undefined);
  const shop = routineRun(d) as string;
  await inFlight(d); // the day’s one turn is marked as sent
  assert.deepEqual(
    planTurns(d, shop),
    [{ state: 'held', marked: true }],
    'the one turn is held and marked at the crash',
  );

  const d2 = await restart(t, d, [answers('too late')], { afterSnapshot: stall.release });
  assert.equal(await d2.settled(shop), 'failed', d2.lines.slice(-12).join(''));
  assert.deepEqual(
    planTurns(d2, shop),
    [{ state: 'used', marked: true }],
    'the marked turn counts used, exactly once, across the crash',
  );

  // The day’s single turn, spent before the crash, is still spent after it. A fresh ask on the account -- a second step,
  // as a second run competing for the last turn would make -- is refused `share_used`, so it would send nothing.
  const second = new PlanLeaves({ store: () => d2.store, clock: d2.host.clock }).reserve({
    runId: shop,
    stepId: 'stp_2',
    attempt: 0,
    account,
    attended: false,
  });
  assert.ok(
    'refused' in second && second.refused === 'share_used',
    `a second ask gets no turn; got ${JSON.stringify(second)}`,
  );
  assert.equal(
    d2.probe.sessions.flatMap((s) => s.pushed).length,
    0,
    'the recovered daemon asks the plan for nothing',
  );
});
