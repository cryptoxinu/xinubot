import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { registerJob } from '../../src/scheduler/registries.ts';
import type { JobOutput, JobParts } from '../../src/scheduler/registries.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import type { Tool } from '../../src/tools/types.ts';
import { MINUTE } from '../support/scheduler-lab.ts';
import type { Script } from '../support/scripted-worker.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { ACCOUNTS, Feed, bySlack, speaks, triggersLab, watches } from '../support/triggers-lab.ts';

// What fired some work goes away while the work is on.

const KEYS = ['one', 'two', 'three'];
const eventsOf = (all: readonly { readonly events: readonly { [key: string]: unknown }[] }[]): unknown[][] =>
  all.map((i) => i.events.map((e) => e['key']));

/** One of its operations only reads. */
const LOOKS: Tool = {
  ...{ name: 'slack', description: 'A chat.', load: 'always' },
  operations: {
    history: { schema: { type: 'object' }, effect: 'read', labels: 'per_result' },
    react: { schema: { type: 'object' }, effect: 'internal_write', labels: 'per_result' },
  },
  run: () => Promise.reject(new Error('nobody calls it')),
};

/** `job`: what it answers, and what it is to the owner's things. */
async function waiting(
  t: TestContext,
  job?: { effect: 'free' | 'asks'; answer: () => JobOutput; parts?: Pick<JobParts, 'cutOff' | 'hasBegun'> },
) {
  const feed = new Feed();
  const seen: { events: readonly { [key: string]: unknown }[]; state: unknown }[] = [];
  const lab = await triggersLab(
    t,
    { 'message:slack': feed },
    {
      wire(h) {
        h.extend('toolRegistry', (tools) => tools.register(LOOKS));
        if (job === undefined) return;
        const run = (i: (typeof seen)[number]) => {
          seen.push(i);
          return Promise.resolve(job.answer());
        };
        registerJob('acts', run, { ...job.parts, effectOf: () => job.effect });
      },
    },
  );
  feed.names = (_, __, keys) => keys.map((k) => `the message ${k}`);
  await lab.make(
    watches('waiting', bySlack, job === undefined ? {} : { job: { runner: 'acts', params: {} } }),
  );
  const come = async (): Promise<void> => {
    for (const key of KEYS) feed.add(key);
    await lab.tell('message:slack');
  };
  const state = (key: string) => {
    const o = lab.all('waiting').find((x) => x.key === key);
    return o?.foldedInto === undefined
      ? [o?.state, o?.reason]
      : [`with ${lab.all('waiting').find((x) => x.id === o.foldedInto)?.key ?? ''}`, o.reason];
  };
  return { lab, feed, seen, come, state };
}

for (const gone of KEYS) {
  test(`lost.report: when "${gone}" goes during the script, the others are told by a new one`, async (t) => {
    const { lab, feed, come, state } = await waiting(t);
    lab.scripts.answer = ({ input }) => {
      feed.holds = (keys) => ({ keys: keys.filter((k) => k !== gone) });
      const said = eventsOf([input]).flat().join(' and ');
      return { result: 'report', text: `New: ${said}.`, state: said };
    };
    await come();
    const rest = KEYS.filter((k) => k !== gone);
    assert.deepEqual(eventsOf(lab.scripts.seen.map((j) => j.input)), [KEYS, rest]);
    assert.equal(lab.scripts.seen[1]?.input.state, null, 'what the first one saved spoke of all three');
    assert.deepEqual(lab.told('text'), [`New: ${rest.join(' and ')}.`]);
    assert.deepEqual(state(gone), ['gated_out', 'changed']);
    assert.deepEqual(state(rest[0] ?? ''), ['done', undefined]);
    assert.deepEqual(state(rest[1] ?? ''), [`with ${rest[0] ?? ''}`, 'folded']);
    await lab.b.crash();
    await lab.pass(5 * MINUTE, MINUTE);
    assert.equal(lab.scripts.seen.length, 2, 'and once');
  });
}

test('lost.report: nothing is told and nothing runs again when all of them have gone', async (t) => {
  const { lab, feed, come } = await waiting(t);
  lab.scripts.answer = () => {
    feed.holds = () => ({ keys: [] });
    return { result: 'report', text: 'Three are new.' };
  };
  await come();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
  assert.deepEqual([lab.told('text'), lab.notices('automation_failed')], [[], []]);
});

for (const effect of ['asks', 'free'] as const) {
  test(`lost.effects: a job that is ${effect === 'free' ? 'free runs again' : 'not free runs once'} when one of its messages has gone`, async (t) => {
    let lose = (): void => {};
    const answer = (): JobOutput => {
      lose();
      return { result: 'report', text: 'All of them are filed.', state: 'filed' };
    };
    const { lab, feed, seen, come, state } = await waiting(t, { effect, answer });
    lose = () => void (feed.holds = (keys) => ({ keys: keys.filter((k) => k !== 'one') }));
    await come();
    await lab.pass(5 * MINUTE, MINUTE);
    assert.deepEqual(state('one'), ['gated_out', 'changed']);
    const rest = ['two', 'three'];
    if (effect === 'free') {
      assert.deepEqual(eventsOf(seen), [KEYS, rest]);
      assert.deepEqual(lab.told('text'), ['All of them are filed.']);
      return;
    }
    assert.deepEqual(eventsOf(seen), [KEYS]);
    assert.deepEqual(state('two'), ['done', undefined]);
    assert.deepEqual(lab.told('text'), [], 'its words may speak of the one that has gone');
    assert.deepEqual(lab.notices('automation_failed'), [
      '“On waiting” has run, but part of what started it is gone since. So its result was not sent. Look for yourself: the message two , the message three',
    ]);
    // What it has saved stands, so that its next work does not do the same again.
    feed.add('four');
    await lab.tell('message:slack');
    assert.deepEqual([eventsOf(seen)[1], seen[1]?.state], [['four'], 'filed']);
  });
}

test('lost.effects: when all has gone after a job that is not free, the owner hears that it has run, and what it saved stands', async (t) => {
  let lose = (): void => {};
  const answer = (): JobOutput => {
    lose();
    return { result: 'report', text: 'All of them are filed.', state: 'filed' };
  };
  const { lab, feed, seen, come } = await waiting(t, { effect: 'asks', answer });
  lose = () => void (feed.holds = () => ({ keys: [] }));
  await come();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([seen.length, lab.told('text')], [1, []]);
  assert.deepEqual(lab.notices('automation_failed'), [
    '“On waiting” has run, but what started it is gone since. So its result was not sent.',
  ]);
  lose = () => {};
  feed.holds = (keys) => ({ keys });
  feed.add('four');
  await lab.tell('message:slack');
  assert.deepEqual([eventsOf(seen)[1], seen[1]?.state], [['four'], 'filed']);
});

test('lost.effects: a job that failed is not begun again because one of its messages went', async (t) => {
  let lose = (): void => {};
  const answer = (): JobOutput => {
    lose();
    throw new Error('it broke in the middle');
  };
  const { lab, feed, seen, come, state } = await waiting(t, { effect: 'asks', answer });
  lose = () => void (feed.holds = (keys) => ({ keys: keys.filter((k) => k !== 'one') }));
  await come();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([seen.length, state('one')[0]], [1, 'failed']);
});

for (const effect of ['free', 'asks'] as const)
  test(`lost.held: what a job that is ${effect === 'free' ? '' : 'not '}free has found is not lost when its connection stops meanwhile`, async (t) => {
    let stop = (): void => {};
    const answer = (): JobOutput => {
      stop();
      return { result: 'report', text: 'Three are new.', state: 'seen' };
    };
    const { lab, seen, come } = await waiting(t, { effect, answer });
    const { b } = lab;
    const holds = b.port('accountHolds');
    stop = () => b.tx((tx) => holds.hold(tx, ACCOUNTS.slack));
    await come();
    const held = lab.told('text');
    stop = () => {};
    b.tx((tx) => holds.release(tx, ACCOUNTS.slack));
    await lab.pass(5 * MINUTE, MINUTE);
    // One that is free waits for the connection and looks again. The other does nothing twice, so it is told at once.
    assert.deepEqual([held, seen.length], effect === 'free' ? [[], 2] : [['Three are new.'], 1]);
    assert.deepEqual([lab.told('text'), lab.notices('automation_failed')], [['Three are new.'], []]);
    assert.deepEqual(eventsOf(seen).at(-1), KEYS);
  });

test('lost.held: a job that is not free and wanted a model says that it has run when its connection stops meanwhile', async (t) => {
  let stop = (): void => {};
  const answer = (): JobOutput => {
    stop();
    return { result: 'nothing', wake: { context: 'Three are new.' }, state: 'seen' };
  };
  const { lab, seen, come } = await waiting(t, { effect: 'asks', answer });
  const { b } = lab;
  const holds = b.port('accountHolds');
  stop = () => b.tx((tx) => holds.hold(tx, ACCOUNTS.slack));
  await come();
  b.tx((tx) => holds.release(tx, ACCOUNTS.slack));
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([seen.length, lab.runs().length], [1, 0]);
  assert.deepEqual(lab.notices('automation_failed'), [
    '“On waiting” has run, but one of its connections was stopped meanwhile. So its result was not sent. Look for yourself: the message one , the message two , the message three',
  ]);
});

const without =
  (...gone: string[]): Feed['holds'] =>
  (keys) => ({ keys: keys.filter((k) => !gone.includes(k)) });

for (const [what, holds] of Object.entries<Feed['holds']>({
  'all of it has gone': () => ({ keys: [] }),
  'one of it has gone': without('one'),
  'nobody can say whether it holds': (keys) => ({ keys, unknown: true }),
}))
  test(`lost.unsafe: what is not safe now is told also when ${what}`, async (t) => {
    let lose = (): void => {};
    const answer = (): JobOutput => {
      lose();
      return { result: 'report', text: 'The door may be open.', toldIfStopped: true };
    };
    const { lab, feed, seen, come } = await waiting(t, { effect: 'asks', answer });
    lose = () => void (feed.holds = holds);
    await come();
    await lab.pass(5 * MINUTE, MINUTE);
    assert.deepEqual(
      [seen.length, lab.told('text'), lab.notices('automation_failed')],
      [1, ['The door may be open.'], []],
    );
  });

for (const effect of ['asks', 'free'] as const)
  test(`lost.kept_back: when nobody can check before the report goes out, a job that is ${effect === 'free' ? 'free finds the same again' : 'not free keeps what it saved'}`, async (t) => {
    let lose = (): void => {};
    const answer = (): JobOutput => {
      lose();
      return { result: 'report', text: 'All of them are filed.', state: 'filed' };
    };
    const { lab, feed, seen, come } = await waiting(t, { effect, answer });
    lose = () =>
      void (feed.holds = (keys, when) => ({ keys, ...(when === 'delivery' ? { unknown: true } : {}) }));
    await come();
    assert.deepEqual([seen.length, lab.told('text')], [1, []]);
    lose = () => {};
    feed.holds = (keys) => ({ keys });
    feed.add('four');
    await lab.tell('message:slack');
    assert.deepEqual([seen.length, seen[1]?.state], [2, effect === 'free' ? null : 'filed']);
  });

/** What it had begun before a restart may have left something open. */
const OPEN = {
  cutOff: () => ({
    result: 'report',
    card: {
      kind: 'notice',
      body: { code: 'house_not_safe', text: 'The door may be open.', actions: ['ack'] },
    },
    labels: NO_LABELS,
  }),
  hasBegun: () => true,
} satisfies Pick<JobParts, 'cutOff' | 'hasBegun'>;

for (const [what, end] of Object.entries({
  'it breaks': ['failed', 'failed'],
  'what started it has gone': ['gated_out', 'changed'],
  'nobody can say whether that holds': ['failed', 'not_known'],
  'it is held': ['skipped', 'held'],
}))
  test(`lost.cut_off: what had begun and does not go on tells at once what may stand open, when ${what}`, async (t) => {
    const answer = (): JobOutput => {
      throw new Error('it broke in the middle');
    };
    const { lab, feed, come, state } = await waiting(t, { effect: 'asks', answer, parts: OPEN });
    if (what === 'what started it has gone') feed.holds = () => ({ keys: [] });
    if (what === 'nobody can say whether that holds') feed.holds = (keys) => ({ keys, unknown: true });
    if (what === 'it is held')
      feed.confirm = (_, keys) => {
        lab.b.tx((x) => void lab.b.port('holds').add(x, { bot: 'primary', slug: 'waiting' }, 'owner'));
        return Promise.resolve({ keys });
      };
    await come();
    assert.deepEqual(lab.notices('house_not_safe'), ['The door may be open.']);
    assert.deepEqual(state('one'), end);
    await lab.pass(5 * MINUTE, MINUTE);
    assert.equal(lab.notices('house_not_safe').length, 1, 'and once');
    assert.deepEqual(lab.notices('automation_failed'), [], 'one card says it');
  });

test('lost.cut_off: a hold on what waits after a restart does not keep back what may stand open', async (t) => {
  let isOpen = false;
  const parts = { ...OPEN, cutOff: () => (isOpen ? OPEN.cutOff() : null) };
  const answer = (): JobOutput => ({ result: 'nothing' });
  const { lab, feed, seen, come, state } = await waiting(t, { effect: 'asks', answer, parts });
  feed.holds = (keys) => ({ keys, unknown: true });
  await come();
  assert.equal(state('one')[0], 'due');
  isOpen = true;
  lab.b.tx((x) => void lab.b.port('holds').add(x, { bot: 'primary', slug: 'waiting' }, 'owner'));
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([lab.notices('house_not_safe'), seen.length], [['The door may be open.'], 0]);
  assert.deepEqual(state('one'), ['skipped', 'held']);
});

test('lost.missed: work that did nothing says so of those that still hold, and never that it has run', async (t) => {
  let lose = (): void => {};
  const answer = (): JobOutput => {
    lose();
    return { result: 'report', text: 'It came too late.', over: 'missed' };
  };
  const { lab, feed, seen, come, state } = await waiting(t, { effect: 'asks', answer });
  lose = () => void (feed.holds = without('one'));
  await come();
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual(
    [seen.length, lab.told('text'), lab.notices('automation_failed')],
    [1, ['It came too late.'], []],
  );
  assert.deepEqual(
    [state('one'), state('two')],
    [
      ['gated_out', 'changed'],
      ['skipped', 'missed'],
    ],
  );
});

/** Reads what has come, does `calls`, and shows a card of what it was given. `before` go before it, `during` meanwhile. */
async function prompted(
  t: TestContext,
  calls: { tool: string; operation: string }[],
  words: string | null,
  { before = [], during = ['one'] }: { before?: string[]; during?: string[] } = {},
) {
  const x = await waiting(t);
  const { lab, feed } = x;
  const given: string[] = [];
  const run: Script = (ctx) => {
    const [o] = lab.all('asks').filter((y) => y.runId === ctx.run.id);
    given.push(KEYS.filter((k) => (o === undefined ? '' : lab.givenTo(o)).includes(`"${k}"`)).join(' and '));
    for (const c of calls) ctx.endStep(ctx.beginStep({ kind: 'tool', ...c }).id, { status: 'done' });
    feed.holds = without(...before, ...during);
    ctx.commit((y) => {
      ctx.takeInputs(y);
      if (words !== null)
        y.putCard({
          ...{ kind: 'text', threadId: ctx.run.threadId, runId: ctx.run.id, createdBy: 'bot' },
          ...{ labels: NO_LABELS, body: { markdown: `${words} ${given.at(-1) ?? ''}` } },
        });
    });
    return { state: words === null ? 'nothing_to_do' : 'succeeded' };
  };
  lab.b.worker.usual = run;
  await lab.make(watches('asks', bySlack, { prompt: 'Say what is new.', tools: ['slack'] }));
  feed.holds = without(...before);
  for (const key of KEYS) feed.add(key);
  await lab.tell('message:slack');
  await lab.pass(5 * MINUTE, MINUTE);
  const open = lab.b.cards('text').filter((c) => c.state === 'open');
  const ends = KEYS.map((key) => lab.all('asks').find((y) => y.key === key)).map((o) => [
    o?.state,
    o?.reason,
  ]);
  return { ...x, given, ends, open: open.map((c) => c.body['markdown']) };
}

test('lost.run: a run that has only looked is done again without the message that has gone', async (t) => {
  const { lab, given, open, ends } = await prompted(t, [{ tool: 'slack', operation: 'history' }], 'New:');
  assert.deepEqual(given, ['one and two and three', 'two and three']);
  assert.deepEqual(open, ['New: two and three']);
  assert.deepEqual(ends[0], ['gated_out', 'changed']);
  assert.deepEqual(ends[1], ['done', undefined]);
  assert.deepEqual(lab.notices('automation_failed'), []);
});

test('lost.run: a run that may have done something is not done again, and the owner hears of it', async (t) => {
  const { lab, given, open, ends } = await prompted(t, [{ tool: 'slack', operation: 'react' }], 'Filed:');
  assert.deepEqual([given, open], [['one and two and three'], []]);
  assert.deepEqual(
    [ends[0], ends[1]],
    [
      ['gated_out', 'changed'],
      ['done', undefined],
    ],
  );
  assert.deepEqual(lab.notices('automation_failed'), [
    '“On asks” has run, but part of what started it is gone since. So its result was not sent. Look for yourself: the message two , the message three',
  ]);
});

test('lost.run: a run that had nothing to say stays the only one', async (t) => {
  const { lab, given, open } = await prompted(t, [], null);
  assert.deepEqual([given.length, open, lab.notices('automation_failed')], [1, [], []]);
});

test('lost.before: a run loses nothing by a message that had gone before it began', async (t) => {
  const looks = [{ tool: 'slack', operation: 'history' }];
  const { lab, given, open, ends } = await prompted(t, looks, 'New:', { before: ['one'], during: [] });
  assert.deepEqual([given, open], [['two and three'], ['New: two and three']]);
  // It stays one with those that came with it.
  assert.deepEqual(ends[0], ['done', undefined]);
  assert.deepEqual(lab.notices('automation_failed'), []);
});

test('lost.before: a run that loses another one is done again with the last', async (t) => {
  const looks = [{ tool: 'slack', operation: 'history' }];
  const { given, open, ends } = await prompted(t, looks, 'New:', { before: ['one'], during: ['two'] });
  assert.deepEqual([given, open], [['two and three', 'three'], ['New: three']]);
  // The first had gone before, and is over with the one that went now.
  assert.deepEqual(
    [ends[1], ends[2]],
    [
      ['gated_out', 'changed'],
      ['done', undefined],
    ],
  );
});

test('lost.before: a model that takes over a failed script loses nothing by it either', async (t) => {
  const { lab, feed } = await waiting(t);
  await lab.make(watches('paid', bySlack, { budget: { perRunMicro: 100, perDayMicro: 1000 } }));
  lab.scripts.answer = ({ input }) => {
    if (input.automation === 'paid') throw new Error('it broke');
    return { result: 'nothing' };
  };
  lab.b.worker.usual = (ctx) => {
    ctx.commit((y) => {
      ctx.takeInputs(y);
      y.putCard({
        ...{ kind: 'text', threadId: ctx.run.threadId, runId: ctx.run.id, createdBy: 'bot' },
        ...{ labels: NO_LABELS, body: { markdown: 'The script broke.' } },
      });
    });
    return { state: 'succeeded' };
  };
  feed.holds = without('one');
  for (const key of KEYS) feed.add(key);
  await lab.tell('message:slack');
  await lab.pass(5 * MINUTE, MINUTE);
  assert.equal(lab.scripts.seen.filter((j) => j.input.automation === 'paid').length, 1);
  assert.deepEqual([lab.runs().length, lab.told('text')], [1, ['The script broke.']]);
});

const byGithub: Trigger = {
  ...{ kind: 'event_source', extract: { type: 'text' }, state: 'changed', cooldown: 0 },
  source: { type: 'registered', name: 'github', params: {} },
};

test('lost.run: the words of a run without tools are of what remains', async (t) => {
  const feed = new Feed();
  const lab = await triggersLab(t, { 'registered:github': feed });
  await lab.make(watches('checks', byGithub, { prompt: 'Say what failed.' }));
  lab.b.worker.usual = (ctx) => {
    const [o] = lab.all('checks').filter((x) => x.runId === ctx.run.id);
    const given = o === undefined ? '' : lab.givenTo(o);
    feed.holds = (keys) => ({ keys: keys.filter((k) => k !== 'one') });
    return speaks(lab, KEYS.filter((k) => given.includes(`"${k}"`)).join(' and '))(ctx);
  };
  for (const key of KEYS) feed.add(key);
  await lab.tell('registered:github');
  await lab.pass(5 * MINUTE, MINUTE);
  assert.deepEqual([lab.told('text'), lab.runs().length], [['two and three'], 2]);
});
