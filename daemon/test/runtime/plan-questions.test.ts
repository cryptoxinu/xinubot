import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { writeOrigin } from '../../src/engine/origin.ts';
import { idMaker } from '../../src/ids.ts';
import { ownerReader } from '../../src/policy/owner-reader.ts';
import { secondLook } from '../../src/policy/second-look.ts';
import type { ModelClient } from '../../src/models/types.ts';
import { PlanLeaves } from '../../src/runtime/plan-leaves.ts';
import { sceptic } from '../../src/skills/learn/challenge.ts';
import { valuesFrom } from '../../src/tasks/inputs/ask.ts';
import { budgetsIn } from '../../src/tasks/inputs/budgets.ts';
import { callParts } from '../../src/tasks/teach/call-parts.ts';
import { askOnce } from '../../src/tasks/teach/one-call.ts';
import { writeUp } from '../../src/tasks/teach/writer.ts';
import { NONE, HEALTH } from '../../src/tools/labels.ts';
import { extracted } from '../../src/trackers/extract.ts';
import { answers, planDaemon, planSignIn } from '../support/plan-daemon.ts';
import { lab, signIn } from '../support/codex-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const signal = new AbortController().signal;
const labels = { ...NONE, spaces: ['personal'] };
const question = {
  system: 'Read the city.',
  body: 'Paris',
  labels,
  output: { type: 'object', required: ['city'], properties: { city: { type: 'string' } } },
  maxOutputTokens: 100,
  ms: 4000,
};
const city = { city: 'Paris' };
async function run(d: WholeDaemon, source: 'owner' | 'automation' = 'owner') {
  const runId = idMaker(d.host.clock)('run');
  const threadId = await d.thread();
  d.store.tx((t) => {
    t.prepare(
      `INSERT INTO runs (id,root_id,thread_id,bot,space,source,mode,attended,state,model,lane,budget_micro,spent_micro,generation,created_at)
       VALUES (?1,?1,?2,'primary','personal',?3,'ask',?4,'queued','','runtime',0,0,0,?5)`,
    ).run([runId, threadId, source, source === 'owner' ? 1 : 0, d.host.clock.now()]);
    writeOrigin(t, runId, source === 'owner' ? 'owner_message' : 'schedule');
    t.prepare("UPDATE runs SET state = 'running' WHERE id = ?").run([runId]);
  });
  return { runId, threadId, bot: 'primary', space: 'personal' };
}
async function setup(t: TestContext, ...replies: unknown[]) {
  return signed(t, 'owner', replies);
}
async function signed(t: TestContext, source: 'owner' | 'automation', replies: unknown[]) {
  const d = await planDaemon(
    t,
    replies.map((x) => answers(JSON.stringify(x))),
    { force: false },
  );
  await d.host.need('scheduler');
  const account = planSignIn(d);
  const of = await run(d, source);
  return { d, account, of, p: callParts(d.host, 'talk'), background: callParts(d.host, 'background') };
}

test('questions.teach: a plan alone writes the routine and reads its missing values', async (t) => {
  const { d, of, p } = await setup(
    t,
    {
      title: 'Train times',
      when: 'When I travel',
      exact: true,
      inputs: [],
      sources: [],
      steps: [{ words: 'List the trains', source: null }],
      rules: [],
      result: { form: 'text', fields: [] },
    },
    city,
    { fare: { is: 'accepts', value: null } },
  );
  const proposal = await writeUp(
    p,
    {
      ...of,
      task: null,
      tools: [],
      items: [],
      sites: [],
      said: [{ messageId: 'one', words: 'When I travel list the trains.', items: [], masked: [] }],
    },
    signal,
  );
  assert.equal(proposal?.title, 'Train times');
  const found = await valuesFrom(
    p,
    of,
    { labelled: new Map(), rest: 'I want to visit Paris', replacements: new Map() },
    [{ name: 'city', type: 'place', required: true }],
    signal,
  );
  assert.equal(found.get('city'), 'Paris');
  const prices = await budgetsIn(
    p,
    { ...of, signal, stepId: 'fare' },
    ['fare'],
    'Yes, that works.',
    [{ name: 'fare', value: '$35' }],
    [{ name: 'fare', type: 'money', required: true }],
  );
  assert.deepEqual(prices.values, [{ name: 'fare', value: '$35', from: 'answer' }]);
  assert.equal(d.probe.sessions.length, 4);
  for (const session of d.probe.sessions) {
    assert.equal(session.pushed.length, 1);
    assert.deepEqual(session.opts.mcpServers['xinu']?.tools, []);
    assert.deepEqual(session.opts.tools, []);
    assert.match(JSON.stringify(session.pushed), /JSON Schema/);
  }
  assert.equal(d.rows('SELECT id FROM plan_turns').length, 0);
  assert.equal(d.rows('SELECT id FROM usage WHERE run_id=?', of.runId).length, 4);
  assert.equal(d.script.seen.length, 0);
});

test('questions.codex: a ChatGPT plan can answer without using the spare key', async (t) => {
  const d = await lab(t, {
    plays: [
      (x) => {
        x.say(JSON.stringify(city));
      },
    ],
  });
  await signIn(d);
  const of = await run(d);
  const p = callParts(d.host, 'talk');
  const answer = await askOnce(p, of, question, signal);
  assert.equal(answer, JSON.stringify(city));
  assert.equal(d.script.seen.length, 0);
});

test('questions.policy: the reader of an order and the second look can ask the plan', async (t) => {
  const {
    d,
    of,
    background: p,
  } = await setup(
    t,
    { ordered: 'no', message: 'm', receivers: [], is_set: false, time: 'not_now' },
    { verdict: 'wrong_receiver' },
  );
  const q = { of, labels, stepId: 'review', tool: 'mail', operation: 'send' };
  const words = { id: 'm', text: 'Send Hello to Pat.' };
  const now = d.host.clock.now();
  const own = await ownerReader(p)({
    ...q,
    said: [{ ...words, at: now, deviceId: 'phone', isHere: true, isCut: false, isProved: true }],
    now,
    zone: 'UTC',
    botSaid: null,
    whileClosed: [],
    deletes: false,
    people: [],
    target: {},
    text: 'Hello',
  });
  assert.equal(own, 'not');
  const look = secondLook(p, { store: () => d.store, choice: () => null });
  assert.equal(await look({ ...q, said: [words.text], act: { to: 'Lee' }, first: null }), 'wrong_receiver');
});

test('questions.learn: a tracker and a proposed correction can use the plan', async (t) => {
  const { d, of, background: p } = await setup(t, city, { keep: true, against: null });
  const item = {
    kind: 'mail' as const,
    ref: 'one',
    accountId: 'mail',
    at: 1,
    text: 'Paris',
    content: 'one',
    labels,
    people: [],
    subject: 'Trip',
    link: '',
    sender: 'Pat',
    isAutomatic: false,
    isAnswered: false,
  };
  const value = await extracted(
    p,
    {
      name: 'city',
      system: question.system,
      output: question.output,
      mostTokens: 100,
      requestOf: (x) => x.text,
      validate: (raw, x) => (raw['city'] === x.text ? x.text : null),
    },
    { of, stepId: 'row', item, more: undefined },
    signal,
  );
  assert.equal(value, 'Paris');
  const verdict = await sceptic(p, (fn) => d.store.readTx(fn))(
    { of, labels, change: 'Show the station', reason: 'The owner asked for it', evidence: [] },
    signal,
  );
  assert.deepEqual(verdict, { keep: true });
});

test('questions.picture: a question with a picture goes to a model that gets it, not to a plan that gets words alone', async (t) => {
  const { d, of, p } = await setup(t, city);
  const sent: unknown[] = [];
  const client = (): ModelClient => ({
    catalogue: () => Promise.resolve([]),
    async *stream(req) {
      sent.push(...req.messages.flatMap((m) => m.content));
      await Promise.resolve();
      yield { type: 'text', index: 0, text: 'seen', done: true };
      yield { type: 'stop', ref: { provider: 'fake', model: 'main' }, reason: 'end' };
    },
  });
  assert.equal(await askOnce({ ...p, client }, of, { ...question, picture: 'a-blob' }, signal), 'seen');
  assert.ok(sent.some((b) => JSON.stringify(b).includes('a-blob')));
  assert.equal(d.probe.sessions.length, 0);
});

test('questions.leave: unattended readers draw on their signed share, never the Today allowance', async (t) => {
  const { d, account, background: p, of: job } = await signed(t, 'automation', [city]);
  const ask = () => askOnce(p, job, question, signal);
  assert.equal(await ask(), null);
  assert.equal(d.probe.sessions.length, 0);
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  leaves.grant({ account, work: 'all', turnsPerDay: 1 });
  assert.equal(await ask(), JSON.stringify(city));
  assert.equal(await ask(), null);
  assert.equal(d.probe.sessions.length, 1);
  assert.equal(
    d.rows("SELECT id FROM plan_turns WHERE state='used' AND step_id NOT LIKE 'today:%'").length,
    1,
  );
});
test('questions.revoke: a leave withdrawn during startup stops the unattended send', async (t) => {
  const { d, account, background: p, of } = await signed(t, 'automation', [city]);
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  leaves.grant({ account, work: 'all', turnsPerDay: 1 });
  const open = d.probe.open.bind(d.probe);
  t.mock.method(d.probe, 'open', ((options) => {
    leaves.end(account, 'owner');
    return open(options);
  }) satisfies typeof open);
  assert.equal(await askOnce(p, of, question, signal), null);
  assert.deepEqual(d.probe.sessions[0]?.pushed, []);
  assert.equal(d.rows("SELECT id FROM plan_turns WHERE state IN ('held', 'used')").length, 0);
});

test('questions.privacy: a new health label stops an attended send during startup', async (t) => {
  const { d, p, of } = await setup(t, city);
  const open = d.probe.open.bind(d.probe);
  t.mock.method(d.probe, 'open', ((options) => {
    d.store.tx((tx) =>
      d.host.port('labels').add(tx, of.threadId, { ...NONE, private: true, privateSources: [HEALTH] }, ''),
    );
    return open(options);
  }) satisfies typeof open);
  assert.equal(await askOnce(p, of, question, signal), null);
  assert.deepEqual(d.probe.sessions[0]?.pushed, []);
});

test('questions.cancel: an owner who stopped waiting during startup sends nothing', async (t) => {
  const { d, p, of } = await setup(t, city);
  const stop = new AbortController();
  const open = d.probe.open.bind(d.probe);
  t.mock.method(d.probe, 'open', ((options) => {
    stop.abort();
    return open(options);
  }) satisfies typeof open);
  assert.equal(await askOnce(p, of, question, stop.signal), null);
  assert.deepEqual(d.probe.sessions[0]?.pushed, []);
  assert.equal(d.rows("SELECT id FROM reservations WHERE state='held'").length, 0);
});

test('questions.bounds: a plan answer must fit the request and its shape; health stays local', async (t) => {
  const { d, p, of } = await setup(t, { missing: 'Paris' }, city, city);
  assert.equal(await askOnce(p, of, question, signal), null);
  assert.equal(await askOnce(p, of, { ...question, maxOutputTokens: 1 }, signal), null);
  assert.equal(
    await askOnce(p, of, { ...question, labels: { ...labels, privateSources: [HEALTH] } }, signal),
    null,
  );
  assert.equal(d.probe.sessions.length, 2);
});
