import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, ModelPickerAnswer } from '@xinu/proto';
import { dataDir } from '../../src/store/datadir.ts';
import { Eyes } from '../pictures/support/eyes.ts';
import { signed } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import { type ScriptError, type Turn, allOf, nothingToKeep } from '../support/scripted-provider/script.ts';
import { accountId } from '../support/sign-in.ts';
import { letIn, notMe } from '../support/strangers.ts';
import { ITS_ID, picker, threeModels } from '../support/three-models.ts';
import { MAKES_ADA, fixed, lines, madeAda, main, refused, sign, threadOf } from '../support/two-models.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// A bot that the owner keeps to one agent (R-736). `main` of `fake` is what the space is set up with, and the three
// models of `other` are another sign-in, which the space may use too.

const ITS_OTHER = accountId('');
const PLAIN = { profile: ITS_ID, provider: 'other', model: 'plain-1' };
const by = (model: string): Turn => ({ expect: { model }, events: [{ text: 'Here.' }, { stop: 'end' }] });
const out = (model: string, error: ScriptError): Turn => ({ expect: { model }, events: [{ error }] });

const keep = (d: WholeDaemon, bot: string, more: JsonObject): Promise<JsonObject> =>
  d.phone.change('POST', '/models/agent', { bot, ...more });
const asked = (d: WholeDaemon): string[] => d.script.seen.map((s) => s.model);
const lastWords = (d: WholeDaemon): string =>
  String(d.rows('SELECT blocks FROM messages ORDER BY n DESC, rowid DESC LIMIT 1')[0]?.['blocks']);
/** What a run that should have ended well says of itself: what the script missed, who was asked, and the last words. */
const why = (d: WholeDaemon): string =>
  [...d.script.faults, `asked: ${asked(d).join()}`, lastWords(d)].join('\n');
/**
 * Words that a refused run has left are read for the memory before the next answer, once after a start. That is a request of
 * its own and takes no turn from the answer.
 */
const readsWhatWasLeft = (d: WholeDaemon): void => {
  d.script.script.answer = nothingToKeep;
};
/** The owner says this, and the bot answers it. */
const answered = async (d: WholeDaemon, thread: string, words: string): Promise<void> => {
  const state = await d.ask(thread, words);
  assert.equal(state, 'succeeded', state === 'succeeded' ? undefined : why(d));
};
const pause = (d: WholeDaemon, profile: string): void =>
  void d.store.tx((t) => t.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([profile]));
const ofBot = (d: WholeDaemon, bot = 'primary'): Promise<ModelPickerAnswer> =>
  picker(d, `scope=bot&id=${bot}&space=personal`);
const withAda = async (t: TestContext, turns: Turn[]): Promise<WholeDaemon> => {
  const d = await threeModels(t, [...MAKES_ADA, ...turns]);
  await madeAda(d);
  return d;
};

test('kept.two_bots: one bot asks only the one agent and another only the other, by the same words', async (t) => {
  const d = await withAda(t, [by('plain-1'), by('main')]);
  await keep(d, 'ada', { only: { profile: ITS_ID } });
  await keep(d, 'primary', { only: { profile: ITS_OTHER } });
  for (const bot of ['ada', 'primary'])
    await answered(d, await threadOf(d, bot), 'Where should we eat in Rome?');
  d.script.check();
  const [ada, first] = [await ofBot(d, 'ada'), await ofBot(d)];
  assert.deepEqual([ada.agent?.only, ada.agent?.elsewhere], [{ profile: ITS_ID }, false]);
  assert.deepEqual(first.agent?.only, { profile: ITS_OTHER });
  assert.match(ada.agent?.words ?? '', /^Only .* answers\.$/);
  assert.deepEqual(ada.agents.map((a) => a.profile).sort(), [ITS_OTHER, ITS_ID].sort());
});

for (const [name, breaks, because] of [
  ['paused', (d: WholeDaemon) => Promise.resolve(pause(d, ITS_ID)), /which is paused/],
  [
    'taken away',
    (d: WholeDaemon) => d.phone.change('DELETE', `/models/sign-ins/${ITS_ID}`, {}),
    /is not connected any more/,
  ],
] as const)
  test(`kept.closed: when its agent is ${name} the bot says so, and nobody else is asked`, async (t) => {
    const d = await threeModels(t, [by('main')]);
    await keep(d, 'primary', { only: { profile: ITS_ID } });
    const id = await d.thread();
    await breaks(d);
    assert.equal(await d.ask(id, 'Where should we eat in Rome?'), 'failed');
    assert.deepEqual(asked(d), [], 'no model was asked, and no other company');
    assert.match(lastWords(d), /This bot uses only /);
    assert.match(lastWords(d), because);
    assert.match(lastWords(d), /Nobody else was asked/);
    assert.match((await ofBot(d)).now, because);
    // The owner lets it go, and it works as before.
    readsWhatWasLeft(d);
    await keep(d, 'primary', { only: null });
    await answered(d, id, 'Where should we eat in Rome?');
    d.script.check();
  });

test('kept.closed: a key that is turned down, or one model that is at its limit, is replaced by nobody', async (t) => {
  const d = await threeModels(t, [out('plain-1', { code: 'provider_auth' }), by('plain-1')]);
  await keep(d, 'primary', { only: PLAIN });
  assert.equal(await d.ask(await d.thread(), 'Hello'), 'failed');
  assert.deepEqual(asked(d), ['plain-1']);
  const { agents } = await ofBot(d);
  assert.equal(agents.find((a) => a.profile === ITS_ID)?.not?.help, 'sign_in');
  // It is tried again at the next word, for only a good answer shows that it works.
  await answered(d, await d.thread(), 'Hello again');
  d.script.check();

  const other = await threeModels(t, [
    out('plain-1', { code: 'provider_capacity', retryAfterMs: 3_600_000 }),
  ]);
  await keep(other, 'primary', { only: PLAIN });
  await other.ask(await other.thread(), 'Hello');
  assert.deepEqual(asked(other), ['plain-1'], 'neither its smaller sister nor the paid one of the space');
  assert.match((await ofBot(other)).now, /^This bot uses only Plain 1, which .* is back .*Nobody else/);
});

test('kept.elsewhere: others stand in only once the owner has said so, and the talk says for whom', async (t) => {
  const d = await threeModels(t, [by('main')]);
  await keep(d, 'primary', { only: { profile: ITS_ID }, elsewhere: true });
  pause(d, ITS_ID);
  await answered(d, await d.thread(), 'Hello');
  d.script.check();
  const { now, agent } = await ofBot(d);
  assert.match(now, /^Main, because .* is paused\.$/i);
  assert.match(agent?.words ?? '', /and others when it cannot/);
  // Without an agent there is nobody to stand in for.
  const made = (await keep(d, 'primary', { only: null })) as unknown as { agent: { elsewhere: boolean } };
  assert.equal(made.agent.elsewhere, false);
});

test('kept.choices: nothing that is chosen for a bot or a talk goes past its agent, and the space does not either', async (t) => {
  const d = await threeModels(t, [by('grand-1'), by('swift-1')]);
  await keep(d, 'primary', { only: { profile: ITS_ID } });
  const id = await d.thread();
  const choose = (scope: string, of: string, choice: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', '/models/choice', { role: 'talk', scope, id: of, choice });
  for (const [scope, of] of [['thread', id] as const, ['bot', 'primary'] as const])
    await assert.rejects(choose(scope, of, fixed(main)), refused('provider_not_allowed'));
  // Said in the talk it is the same, and the owner reads why.
  await d.ask(id, 'Switch to main');
  assert.match(lines(d, id).at(-1) ?? '', /^Nothing was changed: this bot uses only /);
  // One of its own agent's can be chosen.
  await choose('thread', id, fixed({ provider: 'other', model: 'grand-1' }));
  await d.ask(id, 'Hello');
  // What is chosen for everybody says nothing of this bot.
  const shown = await d.phone.change('POST', '/models/everyone/preview', {
    ...{ role: 'talk', choice: fixed(main), keepPerBot: false },
  });
  await d.phone.change('POST', '/models/everyone/apply', {
    ...{ id: shown['id'] ?? '', digest: shown['digest'] ?? '' },
  });
  await d.ask(await d.thread(), 'Hello');
  d.script.check();
});

test('kept.named: for one message the owner can name another agent, and the next one is of its own again', async (t) => {
  const d = await threeModels(t, [by('main'), by('swift-1'), by('grand-1')]);
  await keep(d, 'primary', { only: { profile: ITS_ID } });
  const id = await d.thread();
  await answered(d, id, 'Use main for this: what is a good name for a boat?');
  await answered(d, await d.thread(), 'Good morning!');
  // A bot that is kept to one model is asked for another one of the same agent.
  await keep(d, 'primary', { only: PLAIN });
  await answered(d, await d.thread(), 'Use grand 1 for this: what is a good name for a boat?');
  d.script.check();
});

test('named.closed: an agent that is named and not connected is told, and no other one answers for it', async (t) => {
  const d = await threeModels(t, [by('main')]);
  for (const [name, said] of [
    ['opus', /You asked for Opus, which is not connected/],
    ['chatgpt', /You asked for .*, which is not connected/],
  ] as const) {
    assert.equal(
      await d.ask(await d.thread(), `Use ${name} for this: what is a good name for a boat?`),
      'failed',
    );
    assert.match(lastWords(d), said);
  }
  assert.deepEqual(asked(d), [], 'nothing was asked, and so nothing was paid');
  // Words that name no model are words like any other.
  readsWhatWasLeft(d);
  await answered(d, await d.thread(), 'Use butter for this: a cake for six.');
  d.script.check();
});

test('named.closed: a model that the space may not use is not swapped for another one', async (t) => {
  const d = await threeModels(t, []);
  await d.phone.change('POST', '/models/allow', {
    ...{ profile: ITS_ID, spaces: ['personal'], every: false, models: ['swift-1'] },
  });
  await sign(d);
  await d.ask(await d.thread(), 'Use plain 1 for this: what is a good name for a boat?');
  assert.match(lastWords(d), /You asked for Plain 1, which may not be used in this space/);
  assert.deepEqual(asked(d), []);
});

const BOAT = 'what is a good name for a boat?';

test('named.closed: one whose sign-in is paused is told, also of a company that is on no list, and answers once it is back', async (t) => {
  const d = await threeModels(t, [by('main'), by('grand-1')]);
  readsWhatWasLeft(d);
  pause(d, ITS_ID);
  assert.equal(await d.ask(await d.thread(), `Use grand 1 for this: ${BOAT}`), 'failed');
  assert.match(lastWords(d), /You asked for Grand 1, which is paused\. Nobody else was asked/);
  assert.deepEqual(asked(d), [], 'the model of the space did not answer in its place');
  // Words that name no model are still words like any other.
  await answered(d, await d.thread(), 'Use butter for this: a cake for six.');
  assert.deepEqual(new Set(asked(d)), new Set(['main']));
  d.store.tx((tx) => tx.prepare('UPDATE accounts SET paused = 0 WHERE id = ?').run([ITS_ID]));
  await answered(d, await d.thread(), `Use grand 1 for this: ${BOAT}`);
  d.script.check();
});

/** One more sign-in, with a model whose name holds all words of that of another one. */
const NEAR = {
  ...{ id: 'C', label: 'A third key', slug: 'third', wire: 'openai' as const },
  model: 'grand-1-swift',
};
const isToldPaused = async (d: WholeDaemon, name: string, shown: RegExp): Promise<void> => {
  /** Without what is read for the memory. */
  const talked = (): string[] =>
    d.script.seen.flatMap((s) => (nothingToKeep(s) === undefined ? [s.model] : []));
  const before = talked();
  assert.equal(await d.ask(await d.thread(), `Use ${name} for this: ${BOAT}`), 'failed');
  assert.match(lastWords(d), shown);
  assert.match(lastWords(d), /is paused\. Nobody else was asked/);
  assert.deepEqual(talked(), before, 'nobody else has answered in its place');
};

test('named.exact: a paused model of exactly that name is not replaced by one whose name is only like it', async (t) => {
  const d = await threeModels(t, [by('grand-1'), by('grand-1')], { signIns: [NEAR] });
  readsWhatWasLeft(d);
  // Of two that are there the whole name counts.
  await answered(d, await d.thread(), `Use grand 1 for this: ${BOAT}`);
  pause(d, ITS_ID);
  await isToldPaused(d, 'grand 1', /You asked for Grand 1,/);
  d.store.tx((tx) => tx.prepare('UPDATE accounts SET paused = 0 WHERE id = ?').run([ITS_ID]));
  pause(d, accountId('C'));
  await answered(d, await d.thread(), `Use grand 1 for this: ${BOAT}`);
  d.script.check();
});

test('named.exact: when no name is the whole one, a model that is there counts more than a paused one, which is told otherwise', async (t) => {
  const d = await threeModels(t, [by('grand-1-swift')], { signIns: [NEAR] });
  readsWhatWasLeft(d);
  pause(d, ITS_ID);
  await answered(d, await d.thread(), `Use grand for this: ${BOAT}`);
  pause(d, accountId('C'));
  await isToldPaused(d, 'grand', /You asked for Grand,/);
  d.script.check();
});

test('named.alone: one that is at its limit is asked alone, and the next time the owner reads it at once', async (t) => {
  const d = await threeModels(t, [
    out('grand-1', { code: 'provider_capacity', retryAfterMs: 3_600_000 }),
    by('main'),
  ]);
  await d.ask(await d.thread(), `Use grand 1 for this: ${BOAT}`);
  assert.deepEqual(asked(d), ['grand-1'], 'the model of the space stood behind it and was not asked');
  assert.equal(await d.ask(await d.thread(), `Use grand 1 for this: ${BOAT}`), 'failed');
  assert.match(lastWords(d), /You asked for Grand 1, which .*Nobody else was asked/);
  assert.deepEqual(asked(d), ['grand-1']);
  // The same question without the name has somebody to answer it.
  readsWhatWasLeft(d);
  await answered(d, await d.thread(), 'What is a good name for a boat?');
  assert.equal(asked(d).at(-1), 'main');
  d.script.check();
});

test('named.alone: one that may not see what the talk holds is not replaced by one that may', async (t) => {
  const d = await threeModels(t, [by('main')]);
  // `main` may see both spaces, and the sign-in of the three only one.
  d.store.tx((tx) => {
    for (const space of ['personal', 'work'])
      signed(tx, {
        ...{ kind: 'provider_entry', key: `${space}/fake`, at: d.host.clock.now() },
        value: {
          ...{ slug: 'fake', kind: 'model', dataClasses: ['public', 'personal', 'work'], trains: 'no' },
          ...{ models: [{ model: 'main', role: 'primary' }], profiles: { [ITS_OTHER]: true } },
        },
      });
  });
  const ofBoth = async (): Promise<string> => {
    const id = await d.thread();
    const labels = JSON.stringify({ ...NO_LABELS, spaces: ['work'] });
    d.store.tx((tx) => tx.prepare('UPDATE threads SET labels = ? WHERE id = ?').run([labels, id]));
    return id;
  };
  await answered(d, await ofBoth(), 'What is a good name for a boat?');
  assert.deepEqual(asked(d), ['main'], 'the model of the space may see it');
  assert.equal(await d.ask(await ofBoth(), `Use grand 1 for this: ${BOAT}`), 'failed');
  assert.deepEqual(asked(d), ['main'], 'and is not asked in the place of the one that was named');
  d.script.check();
});

test('named.alone: one that sees no pictures is told of, and none that sees them answers for it', async (t) => {
  const eyes = new Eyes();
  const d = await threeModels(t, [by('main')], { sees: true, fixtures: eyes.fixtures });
  eyes.folder = dataDir(d.root).blobs;
  const shows = async (words: string): Promise<string> => {
    const file = new Uint8Array(eyes.picture({ text: 'BOAT', coverage: 3 }).bytes);
    const { sha256 } = await d.phone.call('POST', '/blobs', file);
    const about = { name: 'boat.png', mediaType: 'image/png', size: file.length, inputKind: 'attached' };
    const { runId } = await d.phone.send(await d.thread(), words, {
      blocks: [
        { type: 'text', text: words, inputKind: 'typed' },
        { type: 'attachment', blob: sha256 ?? '', ...about },
      ],
    });
    return d.settled(runId as string);
  };
  assert.equal(await shows('What is this?'), 'succeeded', why(d));
  assert.equal(await shows('Use grand 1 for this: what is in the picture?'), 'failed');
  assert.match(lastWords(d), /You asked for Grand 1, which cannot see the picture\. Nobody else was asked/);
  assert.deepEqual(asked(d), ['main'], 'only for the picture without a name');
  d.script.check();
});

/** It begins, and is not done before the clock of the models moves. */
const slowly = (model: string, ...events: Turn['events']): Turn => ({
  expect: { model },
  events: [{ stall_ms: 1_000 }, ...events],
});
const DONE: Turn['events'] = [{ text: 'Here.' }, { stop: 'end' }];
const heardBy = (d: WholeDaemon, model: string): string =>
  d.script.seen
    .filter((s) => s.model === model)
    .flatMap((s) => s.blocks.map((b) => b.text ?? ''))
    .join('\n');
/** The owner says the first, and the others while that is being answered. Waits until all is answered; gives the runs. */
async function meanwhile(
  d: WholeDaemon,
  clock: FakeClock,
  first: string,
  ...then: string[]
): Promise<unknown[]> {
  const id = await d.thread();
  await d.phone.send(id, first);
  await until('the first is asked', () => asked(d).length === 1);
  // What comes in the same millisecond as the question counts as said before it.
  d.later(10);
  for (const words of then) await d.phone.send(id, words);
  await clock.advance(1_000);
  const rests = (): boolean =>
    d.rows('SELECT 1 FROM messages WHERE thread_id = ? AND role = ? AND run_id IS NULL', id, 'owner')
      .length === 0 &&
    d.rows("SELECT 1 FROM runs WHERE thread_id = ? AND state IN ('queued', 'running')", id).length === 0;
  await until('all is answered', rests, 60_000);
  return d.rows('SELECT state FROM runs WHERE thread_id = ? ORDER BY rowid', id).map((r) => r['state']);
}

const LOOKS: Turn['events'] = [
  { tool_call: { name: 'tool_search', args: { op: 'search', query: 'boats' } } },
  { stop: 'tool_calls' },
];
for (const [what, only, goesOn] of [
  ['another agent', PLAIN, false],
  ['the agent that it has', { profile: ITS_OTHER }, true],
] as const)
  test(`kept.own: a bot that is given ${what} while it is at work ${goesOn ? 'goes on' : 'asks the one that it had nothing more'}`, async (t) => {
    const clock = new FakeClock();
    const turns = [slowly('main', ...LOOKS), ...(goesOn ? [by('main')] : [])];
    const d = await threeModels(t, turns, { modelClock: clock });
    const { runId } = await d.phone.send(await d.thread(), 'Where should we eat in Rome?');
    await until('the first is asked', () => asked(d).length === 1);
    await keep(d, 'primary', { only });
    await clock.advance(1_000);
    assert.equal(await d.settled(runId as string), goesOn ? 'succeeded' : 'failed', why(d));
    assert.deepEqual(asked(d), goesOn ? ['main', 'main'] : ['main']);
    if (!goesOn) {
      assert.match(lastWords(d), /given another agent while it was at work/);
      assert.equal(
        d.rows('SELECT state_reason AS reason FROM runs WHERE id = ?', runId as string)[0]?.['reason'],
        'provider_not_allowed',
      );
    }
    d.script.check();
  });

test('kept.own: whom the owner named for a message answers all of it, also when the bot is given an agent meanwhile', async (t) => {
  const clock = new FakeClock();
  const turns = [slowly('grand-1', ...LOOKS), by('grand-1')];
  const d = await threeModels(t, turns, { modelClock: clock });
  const { runId } = await d.phone.send(await d.thread(), `Use grand 1 for this: ${BOAT}`);
  await until('the one that was named is asked', () => asked(d).length === 1);
  await keep(d, 'primary', { only: { profile: ITS_OTHER } });
  await clock.advance(1_000);
  assert.equal(await d.settled(runId as string), 'succeeded', why(d));
  assert.deepEqual(asked(d), ['grand-1', 'grand-1']);
  d.script.check();
});

for (const [whose, only, named, own] of [
  ['of the space', null, 'grand-1', 'main'],
  ['that the bot is kept to', PLAIN, 'main', 'plain-1'],
] as const)
  test(`named.once: what the owner says during an answer by another model is answered by the one ${whose}`, async (t) => {
    const clock = new FakeClock();
    const d = await threeModels(t, [slowly(named, ...DONE), by(own)], { modelClock: clock });
    await keep(d, 'primary', { only });
    const runs = await meanwhile(
      d,
      clock,
      `Use ${named.replace('-', ' ')} for this: ${BOAT}`,
      'And where should we eat in Rome?',
    );
    assert.deepEqual(asked(d), [named, own], why(d));
    assert.match(heardBy(d, named), /boat/);
    assert.doesNotMatch(heardBy(d, named), /Rome/, 'it was named for one message and reads no other');
    assert.match(heardBy(d, own), /Rome/);
    assert.deepEqual(runs, ['succeeded', 'succeeded'], 'each has a run of its own');
    d.script.check();
  });

test('named.once: a further step of that answer does not take the new message along either', async (t) => {
  const clock = new FakeClock();
  const search = { name: 'tool_search', args: { op: 'search', query: 'boats' } };
  const d = await threeModels(
    t,
    [slowly('grand-1', { tool_call: search }, { stop: 'tool_calls' }), by('grand-1'), by('main')],
    { modelClock: clock },
  );
  await meanwhile(d, clock, `Use grand 1 for this: ${BOAT}`, 'And where should we eat in Rome?');
  assert.deepEqual(asked(d), ['grand-1', 'grand-1', 'main'], why(d));
  assert.doesNotMatch(heardBy(d, 'grand-1'), /Rome/);
  d.script.check();
});

test('named.once: a model that is named during an answer by another one answers that message, and not what follows it', async (t) => {
  const clock = new FakeClock();
  const turns = [slowly('main', ...DONE), by('grand-1'), by('main')];
  const d = await threeModels(t, turns, { modelClock: clock });
  const runs = await meanwhile(
    d,
    clock,
    'Where should we eat in Rome?',
    `Use grand 1 for this: ${BOAT}`,
    'It is a small place.',
  );
  assert.deepEqual(asked(d), ['main', 'grand-1', 'main'], why(d));
  assert.match(heardBy(d, 'grand-1'), /boat/);
  assert.doesNotMatch(heardBy(d, 'grand-1'), /small place/);
  assert.deepEqual(runs, ['succeeded', 'succeeded', 'succeeded']);
  d.script.check();
});

test('named.queue: of two that wait and name different models each is answered by its own, and by nobody else', async (t) => {
  const clock = new FakeClock();
  const turns = [slowly('main', ...DONE), by('grand-1'), by('swift-1'), by('main')];
  const d = await threeModels(t, turns, { modelClock: clock });
  // Both wait before the run that answers them has asked anybody, and so does one without a name.
  const runs = await meanwhile(
    d,
    clock,
    'Where should we eat in Rome?',
    `Use grand 1 for this: ${BOAT}`,
    'Use swift 1 for this: what rhymes with Oslo?',
    'And which tree is the tallest?',
  );
  assert.deepEqual(asked(d), ['main', 'grand-1', 'swift-1', 'main'], why(d));
  assert.match(heardBy(d, 'grand-1'), /boat/);
  assert.doesNotMatch(heardBy(d, 'grand-1'), /Oslo|tallest/, 'nothing that came after it');
  assert.match(heardBy(d, 'swift-1'), /Oslo/);
  assert.doesNotMatch(heardBy(d, 'swift-1'), /tallest/);
  assert.deepEqual(runs, ['succeeded', 'succeeded', 'succeeded', 'succeeded'], 'each has a run of its own');
  d.script.check();
});

test('named.queue: what waits before one with a name is not given to that model', async (t) => {
  const clock = new FakeClock();
  const turns = [slowly('grand-1', ...DONE), by('main'), by('swift-1')];
  const d = await threeModels(t, turns, { modelClock: clock });
  await meanwhile(
    d,
    clock,
    `Use grand 1 for this: ${BOAT}`,
    'Where should we eat in Rome?',
    'Use swift 1 for this: what rhymes with Oslo?',
  );
  assert.deepEqual(asked(d), ['grand-1', 'main', 'swift-1'], why(d));
  assert.doesNotMatch(heardBy(d, 'main'), /Oslo/);
  d.script.check();
});

test('named.queue: without a name what waits is answered together, as before', async (t) => {
  const clock = new FakeClock();
  const d = await threeModels(t, [slowly('main', ...DONE), by('main')], { modelClock: clock });
  const runs = await meanwhile(d, clock, 'Where should we eat in Rome?', 'And in Oslo?', 'And in Bern?');
  assert.deepEqual(asked(d), ['main', 'main'], why(d));
  assert.match(heardBy(d, 'main'), /Oslo[^]*Bern/);
  assert.deepEqual(runs, ['succeeded']);
  d.script.check();
});

test('named.queue: when the one that was named cannot be had, what waits behind it is answered, without those words', async (t) => {
  const clock = new FakeClock();
  const d = await threeModels(t, [slowly('main', ...DONE), by('main')], { modelClock: clock });
  readsWhatWasLeft(d);
  const runs = await meanwhile(
    d,
    clock,
    'Where should we eat in Rome?',
    `Use opus for this: ${BOAT}`,
    'And where in Oslo?',
  );
  assert.deepEqual(runs, ['succeeded', 'failed', 'succeeded'], why(d));
  const talked = d.script.seen.filter((s) => nothingToKeep(s) === undefined);
  assert.deepEqual(
    talked.map((s) => s.model),
    ['main', 'main'],
  );
  assert.match(talked.map(allOf).join('\n'), /Oslo/);
  // Of all that was asked, also by the memory, which reads with a model of its own choice.
  assert.doesNotMatch(
    d.script.seen.map(allOf).join('\n'),
    /boat/,
    'nobody is given the words in the place of the one that was named',
  );
  const told = d.rows("SELECT blocks FROM messages WHERE blocks LIKE '%You asked for Opus%'");
  assert.equal(told.length, 1);
  d.script.check();
});

test('kept.undo: it is one change of the bot, which can be taken back to the letter', async (t) => {
  const d = await withAda(t, []);
  const file = async (): Promise<unknown> =>
    (await d.phone.call('GET', '/home/file?path=bots%2Fada%2FBOT.yaml'))['text'];
  const before = await file();
  const { changeId } = await keep(d, 'ada', { only: PLAIN, efficient: true });
  assert.ok(typeof changeId === 'string', 'the change has a name');
  assert.match(String(await file()), /only: other\/plain-1#acc_/);
  assert.equal((await keep(d, 'ada', { only: PLAIN, efficient: true }))['changeId'], undefined);
  await d.phone.change('POST', '/models/everyone/undo', { id: changeId });
  assert.deepEqual((await ofBot(d, 'ada')).agent?.only, undefined);
  assert.doesNotMatch(String(await file()), /only:|efficient:/);
  assert.equal(String(await file()).startsWith(String(before).trimEnd()), true);
});

test('kept.disowned: what a stranger chose for a bot is taken back with all else', async (t) => {
  const d = await threeModels(t, []);
  await keep(d, 'primary', { only: { profile: ITS_OTHER } });
  const mac = await letIn(d, d.phone);
  await mac.change('POST', '/models/agent', {
    ...{ bot: 'primary', only: { profile: ITS_ID }, elsewhere: true, efficient: true },
  });
  await notMe(d, mac);
  const { agent } = await ofBot(d);
  assert.deepEqual([agent?.only, agent?.elsewhere, agent?.efficient], [{ profile: ITS_OTHER }, false, false]);
});

test('kept.route: what is no agent is refused, and a command line opens nothing that costs more', async (t) => {
  const d = await threeModels(t, []);
  const none = accountId('NE');
  for (const [body, code] of [
    [{ only: { profile: none } }, 'invalid_argument'],
    [{ only: { ...PLAIN, model: 'plain-9' } }, 'invalid_argument'],
    [{ only: { profile: ITS_ID, model: 'plain-1' } }, 'invalid_argument'],
  ] as const)
    await assert.rejects(keep(d, 'primary', body), refused(code));
  await assert.rejects(keep(d, 'nobody', { efficient: true }), refused('not_found'));
  assert.equal((await ofBot(d)).agent?.only, undefined, 'and nothing was kept of it');

  const cli = await d.device('cli').pair(d.host.port('pairing').begin().qr);
  const say = (body: JsonObject): Promise<JsonObject> =>
    cli.change('POST', '/models/agent', { bot: 'primary', ...body });
  for (const body of [{ only: null }, { only: { profile: ITS_ID } }, { elsewhere: true }])
    await assert.rejects(say(body), refused('policy_blocked'));
  await say({ efficient: true });
  assert.equal((await ofBot(d)).agent?.efficient, true);
});

test('kept.new_bot: a new bot begins with its agent, and the owner signs it with all else', async (t) => {
  const d = await threeModels(t, [by('plain-1')]);
  const wish = {
    ...{ name: 'Pantry', job: 'Plan dinners for the week.', spaces: ['personal'] },
    look: { shape: 'egg', colour: 'tomato' },
  };
  await assert.rejects(
    d.phone.change('POST', '/bots', { ...wish, only: { profile: accountId('NE') } }),
    refused('invalid_argument'),
  );
  const made = (await d.phone.change('POST', '/bots', {
    ...{ ...wish, only: { profile: ITS_ID }, efficient: true },
  })) as unknown as { slug: string; proposal: { diff: string } };
  assert.match(made.proposal.diff, new RegExp(`\\+ {2}only: ${ITS_ID}`));
  assert.match(made.proposal.diff, /\+ {2}efficient: true/);
  assert.doesNotMatch(made.proposal.diff, /elsewhere/);
});
