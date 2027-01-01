import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { HomeView } from '../../../src/bots/home-repo.ts';
import type { Action } from '../../../src/engine/types.ts';
import { setWorkRules } from '../../../src/policy/registries.ts';
import type { RuleCheck, TaskJson } from '../../../src/tasks/schema/types.ts';
import { rulesOfTasks } from '../../../src/tasks/rules/work.ts';
import { checkFor } from '../../../src/tasks/teach/checks.ts';
import { filesOf } from '../../../src/tasks/teach/files.ts';
import { type Call, open, post, send } from '../../fakes/fixture-tools.ts';
import type { AtWork } from '../../support/engine-start.ts';
import { type PolicyTest, policyStart } from '../../support/policy-start.ts';
import { ruleIds } from '../../support/policy-table.ts';
import { reasonOf, settled } from '../../support/race.ts';
import { TASK_ID } from '../words.ts';

// The owner's rules for a task before every action, in the real engine and policy. The bot runs everything, and a grant
// for the act is in force, so whatever is asked or refused here is so by the rule alone.

const HOUR = 60 * 60_000;
const [KESTREL, WAYLINE] = ['https://kestrel.example', 'https://wayline.example'];
const SOURCES: TaskJson['sources'] = [
  { id: 'kestrel', label: 'Kestrel', origin: KESTREL, route: 'fetch' },
  { id: 'wayline', label: 'Wayline', origin: WAYLINE, route: 'fetch' },
];
type Words = string | [string, RuleCheck];
const taskWith = (...rules: Words[]): TaskJson => ({
  ...{ v: 1, id: TASK_ID, name: 'trips', title: 'Trips', when: 'Whenever I ask for a trip', notFor: [] },
  ...{ inputs: [], sources: SOURCES, steps: [], exact: false, result: { form: 'text' }, madeBy: 'owner' },
  taughtAt: '2026-01-01T00:00:00.000Z',
  rules: rules.map((r, i) => {
    const [words, check] = typeof r === 'string' ? [r, checkFor(r, SOURCES)] : r;
    const from = { messageId: 'msg_1', start: 0, end: words.length };
    return { id: `r${i + 1}`, words, from, ...(check === undefined ? {} : { check }) };
  }),
});

interface Day {
  p: PolicyTest;
  w: AtWork;
  /** What the task is now; null: it is forgotten. */
  is: { task: TaskJson | null; readable: boolean };
  posts: (text?: string) => Call;
  view: () => HomeView | null;
  follows: () => Promise<AtWork>;
}
const takes = (p: PolicyTest, w: AtWork, plan: JsonObject = {}): void =>
  void p.tx((x) =>
    x
      .prepare(
        `INSERT INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at)
         VALUES (?, ?, 'primary', ?, 'chg_1', 1, ?, ?)`,
      )
      .run([p.newId('trn'), w.run.id, TASK_ID, JSON.stringify(plan), p.clock.now()]),
  );
/** The owner starts the chat anew, while the clock shows this time. */
const reset = (p: PolicyTest, thread: string, at: number): void =>
  void p.tx((x) =>
    x
      .prepare(
        `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at, labels, created_at,
           from_seq)
         SELECT ?1, ?2, ifnull(max(session_no), 0) + 1, 'reset', 'x', 'x', ?3, '{}', ?3, (SELECT max(seq) FROM events)
         FROM sessions WHERE thread_id = ?2`,
      )
      .run([p.newId('ent'), thread, at]),
  );
async function day(t: TestContext, task: TaskJson, o: { isTaken?: boolean } = {}): Promise<Day> {
  const is: Day['is'] = { task, readable: true };
  const view = (): HomeView | null => {
    if (!is.readable) return null;
    const files = new Map((is.task ? filesOf('primary', is.task, 'work') : []).map((f) => [f.path, f.text]));
    return {
      ...{ commit: 'c', read: (path) => files.get(path) ?? null },
      ...{ list: () => [...files.keys()], files: () => new Map() },
    };
  };
  const p = await policyStart(t, { wire: () => setWorkRules(rulesOfTasks(view)) });
  p.known(p.slack, 'C1');
  const { tool, operation, subject } = send(post(p.slack));
  assert.ok(subject !== null);
  p.grant({ tool, operation, subject });
  const w = await p.atWork({ mode: 'run_everything' });
  if (o.isTaken !== false) takes(p, w);
  return {
    ...{ p, w, is, view },
    posts: (text) => send(post(p.slack), text),
    follows: async () => {
      await w.end();
      return p.atWork({ thread: w.run.threadId, mode: 'run_everything' });
    },
  };
}
const look = (origin: string, path = '/fares'): Call => open(`${origin}${path}`, { given: 'unchanged' });
const answer = async ({ p, w }: Day, call: Call, run = w.run): Promise<string> =>
  (await p.judge({ run }, call)).answer;

test('in force: "never" refuses the act over the mode and a grant, with the words of the owner', async (t) => {
  const free = await day(t, taskWith('Never send anything.'), { isTaken: false });
  assert.equal(await answer(free, free.posts()), 'allow', 'nothing else stands in the way');

  const d = await day(t, taskWith('Never send anything.'));
  const { p, w } = d;
  const no = await p.judge(w.ctx, d.posts());
  assert.deepEqual([no.answer, no.choices], ['block', []]);
  assert.match(ruleIds(no).join(), /^work\.trn_\w{26}\.r1$/);
  assert.equal(p.port('policy').refusalCode(no), 'policy_blocked');
  assert.match(p.port('policy').refusalText(no) ?? '', /the owner's rule[^"]*"Never send anything\."/);
  assert.equal(await answer(d, look(KESTREL)), 'allow');
  // A run that this one has begun is bound by it like itself.
  assert.equal(await answer(d, d.posts(), p.run(p.child(w.run.id))), 'block');
  // What the rule is called stands in the log, and none of its words.
  const log = JSON.stringify(p.read((r) => r.prepare('SELECT * FROM policy_log').all([])));
  assert.match(log, /work\.trn_/);
  assert.doesNotMatch(log, /Never send/);
  assert.deepEqual(p.service.done, []);
});

test('in force: "ask me before" asks for each act anew, quotes the rule, and a yes is for that act alone', async (t) => {
  const d = await day(t, taskWith('Ask me before you send anything.'));
  const { p, w } = d;
  for (const text of ['The first', 'The second']) {
    const { decision, action } = await p.propose(w.ctx, d.posts(text));
    assert.deepEqual([decision.answer, decision.floor, decision.choices], ['ask', true, ['once', 'deny']]);
    assert.equal(decision.grantId, undefined);
    const id = action?.id ?? '';
    const { body } = p.card(id);
    assert.match(body.rule, /^Your rule for "Trips": "Ask me before you send anything\."/);
    assert.doesNotMatch(body.rule, /trn_/);
    assert.deepEqual(body.choices, ['once', 'deny']);
    p.decide(id, 'once');
    assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  }
  assert.equal(p.service.done.length, 2);
});

test('in force: a value that the owner has not settled is named on the card of the first act, and one yes is enough', async (t) => {
  const d = await day(t, taskWith(), { isTaken: false });
  const { p, w } = d;
  const airport = { name: 'home airport', value: 'Lisbon', from: 'memory' };
  takes(p, w, { inputs: [{ ...airport, isOpen: true }], missing: [] });
  assert.equal(await answer(d, look(KESTREL)), 'allow', 'what only looks goes by the newest');
  const { decision, action } = await p.propose(w.ctx, d.posts('The first'));
  assert.equal(decision.answer, 'ask');
  const id = action?.id ?? '';
  const { rule } = p.card(id).body;
  assert.match(rule, /"Trips".* goes by Lisbon for "home airport".* not settled/);
  p.decide(id, 'once');
  assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  assert.equal(await answer(d, d.posts('The second')), 'allow');
  // The log holds none of the value.
  const log = JSON.stringify(p.read((r) => r.prepare('SELECT * FROM policy_log').all([])));
  assert.doesNotMatch(log, /Lisbon/);

  const sure = await day(t, taskWith(), { isTaken: false });
  takes(sure.p, sure.w, { inputs: [airport], missing: [] });
  assert.equal(await answer(sure, sure.posts()), 'allow', 'nothing else asks');
});

test('in force: a site that is banned is not even read, and "only" these sites leaves out every other', async (t) => {
  const never = await day(t, taskWith('Never use Kestrel.'));
  assert.equal(await answer(never, look(KESTREL)), 'block');
  assert.equal(await answer(never, look('https://m.kestrel.example')), 'block');
  assert.equal(await answer(never, look(WAYLINE)), 'allow');
  const only = await day(t, taskWith(['Only use Kestrel.', { kind: 'only_sites', origins: [KESTREL] }]));
  assert.equal(await answer(only, look(KESTREL)), 'allow');
  assert.equal(await answer(only, look(WAYLINE)), 'block');
});

test('in force: a site with an exception asks once in a run, for each place, also through a child', async (t) => {
  const d = await day(t, taskWith('Never use Kestrel or Wayline for hotels.'));
  const { p, w } = d;
  const { decision, action } = await p.propose(w.ctx, look(KESTREL));
  assert.equal(decision.answer, 'ask');
  const id = action?.id ?? '';
  assert.match(p.card(id).body.rule, /"Never use Kestrel or Wayline for hotels\."/);
  // Until the owner has said yes, each look asks.
  assert.equal(await answer(d, look(KESTREL, '/other')), 'ask');
  p.decide(id, 'once');
  assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  assert.equal(await answer(d, look(KESTREL, '/other')), 'allow');
  assert.equal(await answer(d, look(WAYLINE)), 'ask', 'a yes for one place is none for the other');
  const child = p.run(p.child(w.run.id));
  assert.equal(await answer(d, look(KESTREL, '/third'), child), 'allow');
  assert.equal(await answer(d, look(WAYLINE), child), 'ask');
});

test('in force: a no to a site is no yes', async (t) => {
  const d = await day(t, taskWith('Never use Kestrel for hotels.'));
  const { action } = await d.p.propose(d.w.ctx, look(KESTREL));
  d.p.decide(action?.id ?? '', 'deny');
  assert.equal(await answer(d, look(KESTREL, '/other')), 'ask');
});

test('in force: a rule that comes between the yes and the act still holds it back', async (t) => {
  // The mode had allowed it. Then the owner says that they want to be asked, or never want it.
  for (const [words, code] of [
    ['Ask me before you send anything.', 'needs_approval'],
    ['Never send anything.', 'policy_blocked'],
  ] as const) {
    const d = await day(t, taskWith());
    const { p, w, is } = d;
    const { action } = await p.propose(w.ctx, d.posts());
    assert.equal(action?.state, 'approved');
    is.task = taskWith(words);
    assert.equal(reasonOf(await settled(() => p.send(w.ctx, action?.id ?? ''))), code, words);
    assert.deepEqual(p.service.done, []);
  }
  // Nor does a signature on the very action lift a ban.
  const d = await day(t, taskWith('Ask me before you send anything.'));
  const { action } = await d.p.propose(d.w.ctx, d.posts());
  const id = action?.id ?? '';
  d.p.decide(id, 'once');
  d.is.task = taskWith('Never send anything.');
  assert.equal(reasonOf(await settled(() => d.p.send(d.w.ctx, id))), 'stale_policy');
  assert.deepEqual(d.p.service.done, []);
});

test('in force: a step whose act was done in part, or that nobody has seen, does not count as done', async (t) => {
  const from = [{ messageId: 'msg_1', start: 0, end: 1 }];
  const steps = [{ n: 1, text: 'Book the cheapest at Kestrel', source: 'kestrel', from }];
  const { p, w, view } = await day(t, { ...taskWith(), steps });
  const rules = rulesOfTasks(view);
  for (const [ref, says] of [
    [{ part: true }, /by the record: perhaps done, nobody knows: 1/],
    [{ unseen: true }, /by the record: perhaps done, nobody knows: 1/],
    [{ outcome: 'unverified' }, /by the record: perhaps done, nobody knows: 1/],
    [{ outcome: 'asked' }, /by the record: perhaps done, nobody knows: 1/],
    [{ confirmed: 0, of: 1, awaits: [1] }, /by the record: perhaps done, nobody knows: 1/],
    [{}, /by the record: done: 1/],
  ] as const)
    p.tx((x) => {
      x.prepare(`UPDATE task_runs SET plan = '{"steps":[],"sources":[]}'`).run([]);
      const act = {
        ...{ id: 'act_1', runId: w.run.id, tool: 'browser', operation: 'act', state: 'confirmed' },
        ...{ target: { origin: KESTREL, control: 'Book now' }, receipt: { level: 'read_back', at: 1, ref } },
        facts: { subject: null, risks: [], effect: 'external_effect' },
      } as unknown as Action;
      rules.acted(x, act, () => new Uint8Array(), p.clock.now());
      assert.match(rules.stands(x, w.run.id, p.clock.now()) ?? '', says);
    });
});

test('in force: with the task its rules go, and rules that cannot be read let nothing by', async (t) => {
  const d = await day(t, taskWith('Never send anything.'));
  d.is.task = null;
  assert.equal(await answer(d, d.posts()), 'allow');
  d.is.readable = false;
  assert.equal(await answer(d, d.posts()), 'block');
  assert.equal(await answer(d, look(KESTREL)), 'block');
  const other = await day(t, taskWith('Never send anything.'), { isTaken: false });
  other.is.readable = false;
  assert.equal(await answer(other, other.posts()), 'allow', 'a run without a task reads none');
});

/** A run of a routine that goes on by its task as it was, for the two do not fit any more (R-707). */
async function goesOn(t: TestContext, was: TaskJson, now: TaskJson): Promise<Day> {
  const d = await day(t, now, { isTaken: false });
  takes(d.p, d.w, { steps: [], sources: [], asItWas: was as unknown as JsonObject });
  return d;
}

test('in force: a run that goes by the task as it was is bound by what the owner has forbidden since', async (t) => {
  const d = await goesOn(t, taskWith(), taskWith('Never use Kestrel.'));
  const { p, w } = d;
  const no = await p.judge(w.ctx, look(KESTREL));
  assert.equal(no.answer, 'block');
  assert.match(p.port('policy').refusalText(no) ?? '', /the owner's rule[^"]*"Never use Kestrel\."/);
  assert.equal(await answer(d, look(WAYLINE)), 'allow');
  assert.equal(await answer(d, look(KESTREL), p.run(p.child(w.run.id))), 'block', 'nor does a run below it');
  // Whoever is given a part of this work is told of it as well.
  const rules = rulesOfTasks(d.view);
  const given = p.read((r) => rules.given(r, w.run.id, p.clock.now()));
  assert.deepEqual(
    given.map((x) => x.rules.map((rule) => rule.words)),
    [['Never use Kestrel.']],
  );
  // It is the rule as it stands now that counts.
  d.is.task = taskWith();
  assert.equal(await answer(d, look(KESTREL)), 'allow');
});

test('in force: the rules of the task as it was hold beside those of today, and share no yes with them', async (t) => {
  const both = await goesOn(t, taskWith('Never use Kestrel.'), taskWith('Never use Wayline.'));
  assert.equal(await answer(both, look(KESTREL)), 'block');
  assert.equal(await answer(both, look(WAYLINE)), 'block');

  // The same words are one rule, so one yes is enough.
  const words = 'Never use Kestrel for hotels.';
  const same = await goesOn(t, taskWith(words), taskWith(words));
  const once = await same.p.propose(same.w.ctx, look(KESTREL));
  assert.equal(ruleIds(once.decision).filter((x) => x.startsWith('work.')).length, 1);
  same.p.decide(once.action?.id ?? '', 'once');
  assert.equal(await answer(same, look(KESTREL, '/other')), 'allow');

  // The first rule of today is another one than the first of that day, though both are called r1.
  const d = await goesOn(t, taskWith(words), taskWith());
  const { action } = await d.p.propose(d.w.ctx, look(KESTREL));
  d.p.decide(action?.id ?? '', 'once');
  assert.equal(await answer(d, look(KESTREL, '/other')), 'allow');
  d.is.task = taskWith(['Never use Kestrel for trains.', { kind: 'ask_site', origin: KESTREL }]);
  assert.equal(await answer(d, look(KESTREL, '/third')), 'ask');
});

test('in force: a yes to a site is for the words of that rule, and not for a later one that is called the same', async (t) => {
  const asks = (words: string): TaskJson => taskWith([words, { kind: 'ask_site', origin: KESTREL }]);
  const first = asks('Never use Kestrel for trains.');
  // For a run that goes by the task as it was, and for one that goes by the task of today. One day after the other, for
  // the rules are those of the day that began last.
  for (const begins of [() => goesOn(t, taskWith(), first), () => day(t, first)]) {
    const d = await begins();
    const { action } = await d.p.propose(d.w.ctx, look(KESTREL));
    d.p.decide(action?.id ?? '', 'once');
    assert.equal(await answer(d, look(KESTREL, '/other')), 'allow');
    // It is taken away, and the next one gets the id that is free again.
    d.is.task = taskWith();
    assert.equal(await answer(d, look(KESTREL, '/other')), 'allow');
    d.is.task = asks('Never use Kestrel for ferries.');
    assert.equal(d.is.task.rules[0]?.id, first.rules[0]?.id);
    const next = await d.p.propose(d.w.ctx, look(KESTREL, '/third'));
    assert.equal(next.decision.answer, 'ask');
    assert.match(d.p.card(next.action?.id ?? '').body.rule, /"Never use Kestrel for ferries\."/);
  }
});

test('in force: a yes is for the one act that the card shows, and the next one asks anew', async (t) => {
  const d = await day(t, taskWith('Ask me before you send anything.'));
  const { p, w } = d;
  const { action } = await p.propose(w.ctx, d.posts());
  const id = action?.id ?? '';
  assert.deepEqual([p.action(id).state, p.card(id).state], ['proposed', 'open']);
  assert.match(p.card(id).body.rule, /Ask me before you send anything/);
  assert.equal(await answer(d, d.posts('Another')), 'ask');
  p.decide(id, 'once');
  assert.equal(p.action(id).state, 'approved');
  assert.deepEqual(p.service.done, []);
});

test('in force: the message right after a task is still bound by asking, and by nothing more', async (t) => {
  const d = await day(
    t,
    taskWith('Never send anything.', 'Never use Kestrel.', [
      'Only use Wayline.',
      { kind: 'only_sites', origins: [WAYLINE] },
    ]),
  );
  const { run, ctx } = await d.follows();
  assert.equal(await answer(d, d.posts(), run), 'ask', '"send the second one" is the word of the owner');
  assert.equal(await answer(d, look(KESTREL), run), 'ask');
  assert.equal(await answer(d, look('https://weather.example'), run), 'allow');
  const { action } = await d.p.propose(ctx, d.posts());
  assert.match(d.p.card(action?.id ?? '').body.rule, /"Never send anything\."/);
  await d.p.clock.advance(25 * HOUR);
  assert.equal(await answer(d, d.posts('Later'), run), 'allow', 'a day later the talk is of something else');
});

test('in force: a reset ends what binds the talk after a task, whatever the clock showed then', async (t) => {
  const d = await day(t, taskWith('Never send anything.'));
  const { p, w } = d;
  await w.end();
  const { threadId: thread } = w.run;
  reset(p, thread, p.clock.now() - HOUR);
  const second = await p.atWork({ thread, mode: 'run_everything' });
  assert.equal(await answer(d, d.posts(), second.run), 'allow', 'the task was before the reset');
  // The clock was put back after this one, so the task that comes next has the lower time.
  reset(p, thread, p.clock.now() + HOUR);
  await second.end();
  const third = await p.atWork({ thread, mode: 'run_everything' });
  takes(p, third);
  await third.end();
  const { run } = await p.atWork({ thread, mode: 'run_everything' });
  assert.equal(await answer(d, d.posts(), run), 'ask', 'the task was after the reset');
});

test('in force: a task that the owner says was not meant binds nothing that follows', async (t) => {
  const task = taskWith('Never send anything.');
  const d = await day(t, task);
  const next = await d.follows();
  assert.equal(await answer(d, d.posts(), next.run), 'ask');
  d.is.task = { ...task, notFor: ['Tell Sam that I am late', 'Go on'] };
  assert.equal(await answer(d, d.posts(), next.run), 'allow');
});

test('in force: what the owner sends with their own hand is asked for and not refused', async (t) => {
  const d = await day(t, taskWith('Never send anything.'));
  const card = { ...d.posts(), tool: 'fixture_card_send' };
  assert.equal(await answer(d, card), 'ask');
});

test('in force: a follow-up still asks before acting on a doubtful value despite a grant', async (t) => {
  const d = await day(t, taskWith(), { isTaken: false });
  takes(d.p, d.w, {
    inputs: [{ name: 'home airport', value: 'Lisbon', from: 'memory', isOpen: true }],
    missing: [],
  });
  assert.equal(await answer(d, look(KESTREL)), 'allow');
  const { run, ctx } = await d.follows();
  assert.equal(await answer(d, look(WAYLINE), run), 'allow');
  const { decision, action } = await d.p.propose(ctx, d.posts());
  assert.equal(decision.answer, 'ask');
  assert.match(d.p.card(action?.id ?? '').body.rule, /goes by Lisbon for "home airport".* not settled/);
});
