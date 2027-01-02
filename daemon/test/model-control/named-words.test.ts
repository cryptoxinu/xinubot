import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { asBefore } from '../../src/model-control/named.ts';
import type { KnownKind } from '../../src/models/facts.ts';
import { findRun } from '../../src/engine/rows.ts';
import { givenTo, wasGiven } from '../../src/model-control/chosen-at.ts';
import { registerCodeWork } from '../../src/runtime/code-work.ts';
import { noteDecline } from '../../src/runtime/declined.ts';
import { entriesFromRows } from '../../src/runtime/input.ts';
import { SEEN } from '../../src/tools/session-search/index.ts';
import { signed } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import {
  type ScriptError,
  type Seen,
  type Turn,
  allOf,
  nothingToKeep,
} from '../support/scripted-provider/script.ts';
import { accountId } from '../support/sign-in.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { ITS_ID, threeModels } from '../support/three-models.ts';
import { fixed, main } from '../support/two-models.ts';
import { BACKGROUND, type WholeDaemon } from '../support/whole-daemon.ts';

// What the owner says with the name of who is to answer it, when that one could not be had (R-736): no other model is given
// those words, whoever asks it and for whatever. Beside each stands the same without a name, which is given on as ever.

const BOAT = 'what is a good name for a boat?';
const NAMED = `Use grand 1 for this: ${BOAT}`;
const ROME = 'Where should we eat in Rome?';
const PLAIN = { profile: ITS_ID, provider: 'other', model: 'plain-1' };
const by = (model: string): Turn => ({ expect: { model }, events: [{ text: 'Here.' }, { stop: 'end' }] });
const out = (model: string, error: ScriptError): Turn => ({ expect: { model }, events: [{ error }] });

const all = (d: WholeDaemon, which: (s: Seen) => boolean = () => true): string =>
  d.script.seen.filter(which).map(allOf).join('\n');
const isReading = (s: Seen): boolean => nothingToKeep(s) !== undefined;
const talked = (d: WholeDaemon): string[] => d.script.seen.filter((s) => !isReading(s)).map((s) => s.model);
/** The owner says this in the talk, and it ends so. */
const says = async (d: WholeDaemon, id: string, words: string, ends: string): Promise<void> =>
  assert.equal(await d.ask(id, words), ends, [...d.script.faults, ...talked(d)].join('\n'));
const keep = (d: WholeDaemon, only: JsonObject | null): Promise<unknown> =>
  d.phone.change('POST', '/models/agent', { bot: 'primary', only });
const pause = (d: WholeDaemon): void =>
  void d.store.tx((t) => t.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([ITS_ID]));

/** As the memory of a whole daemon reads behind each answer, with a model of its own. Nothing is worth keeping. */
async function withMemory(t: TestContext, turns: Turn[]): Promise<WholeDaemon> {
  const d = await threeModels(t, turns, { background: true });
  d.script.script.answer = (seen) =>
    seen.model === BACKGROUND ? { events: [{ text: '{"items":[]}' }, { stop: 'end' }] } : nothingToKeep(seen);
  return d;
}
const isRead = (d: WholeDaemon, words: RegExp): Promise<unknown> =>
  until(`memory has read ${String(words)}`, () => words.test(all(d, isReading)));
const rounds = (d: WholeDaemon): string =>
  d
    .rows("SELECT text FROM chunks WHERE kind = 'round'")
    .map((c) => String(c['text']))
    .join('\n');

test('named.memory: words for one that could not be had are read by no model of the memory, and kept in no round', async (t) => {
  const d = await withMemory(t, [by('main')]);
  pause(d);
  const id = await d.thread();
  await says(d, id, NAMED, 'failed');
  await says(d, id, ROME, 'succeeded');
  // It reads one run after the other, so what it makes of the first is done by now.
  await isRead(d, /Rome/);
  assert.deepEqual(talked(d), ['main']);
  assert.doesNotMatch(all(d), /boat/, 'in none of all requests');
  assert.match(rounds(d), /Rome/);
  assert.doesNotMatch(rounds(d), /boat/);
  d.script.check();
});

test('named.memory: once the one that was named has answered, memory reads the words like any other', async (t) => {
  const d = await withMemory(t, [by('grand-1'), by('main')]);
  const id = await d.thread();
  await says(d, id, NAMED, 'succeeded');
  await isRead(d, /boat/);
  assert.match(rounds(d), /boat/);
  await says(d, id, ROME, 'succeeded');
  assert.match(
    all(d, (s) => s.model === 'main'),
    /boat/,
    'and they stand in the talk for whoever answers next',
  );
  d.script.check();
});

test('named.memory: without a name the words of a run that broke are read, and answered by whoever is next', async (t) => {
  const d = await withMemory(t, [out('main', { code: 'provider_error', status: 400 }), by('main')]);
  const id = await d.thread();
  await says(d, id, BOAT, 'failed');
  await isRead(d, /boat/);
  const asked = d.script.seen.length;
  await says(d, id, ROME, 'succeeded');
  assert.match(
    d.script.seen
      .slice(asked)
      .filter((s) => s.model === 'main')
      .map(allOf)
      .join('\n'),
    /boat/,
  );
  d.script.check();
});

/** `main` may see both spaces, and the sign-in of the three only one. */
function seesBoth(d: WholeDaemon): void {
  d.store.tx((tx) => {
    for (const space of ['personal', 'work'])
      signed(tx, {
        ...{ kind: 'provider_entry', key: `${space}/fake`, at: d.host.clock.now() },
        value: {
          ...{ slug: 'fake', kind: 'model', dataClasses: ['public', 'personal', 'work'], trains: 'no' },
          ...{ models: [{ model: 'main', role: 'primary' }], profiles: { [accountId('')]: true } },
        },
      });
  });
}
/** What is put beside the next question comes from the other space, as what is recalled can. It is known only with it. */
function bringsWork(d: WholeDaemon): void {
  const sources = d.host.port('promptSources');
  const before = sources.volatile.bind(sources);
  let isFirst = true;
  sources.volatile = async (i) => {
    const given = await before(i);
    const labels = isFirst ? { ...given.labels, spaces: ['work'] } : given.labels;
    isFirst = false;
    return { ...given, labels };
  };
}

const WAYS: [string, (model: string) => Turn[], (d: WholeDaemon) => void][] = [
  ['its company turns it down', (model) => [out(model, { code: 'provider_auth' })], () => undefined],
  ['it may not see what was put beside them', () => [], bringsWork],
];
for (const [way, turns, prepare] of WAYS)
  for (const isNamed of [true, false])
    test(`named.history: after ${way}, the words of the step that was kept are ${isNamed ? 'given to nobody else' : 'still there when no name was said'}`, async (t) => {
      const model = isNamed ? 'grand-1' : 'plain-1';
      const d = await threeModels(t, [...turns(model), by('main')]);
      d.script.script.answer = nothingToKeep;
      seesBoth(d);
      if (!isNamed) await keep(d, PLAIN);
      prepare(d);
      const id = await d.thread();
      await says(d, id, isNamed ? NAMED : BOAT, 'failed');
      const steps = d.rows(
        "SELECT s.status FROM steps s JOIN runs r ON r.id = s.run_id WHERE r.thread_id = ? AND s.kind = 'model' AND s.session_id IS NOT NULL",
        id,
      );
      assert.deepEqual(
        steps.map((s) => s['status']),
        ['failed'],
        'the whole input was kept before it was refused',
      );
      const asked = d.script.seen.length;
      if (!isNamed) await keep(d, null);
      await says(d, id, ROME, 'succeeded');
      const later = d.script.seen.slice(asked);
      assert.deepEqual(
        later.filter((s) => !isReading(s)).map((s) => s.model),
        ['main'],
      );
      const holds = (text: string): void =>
        isNamed ? assert.doesNotMatch(text, /boat/) : assert.match(text, /boat/);
      holds(later.map(allOf).join('\n'));

      // The same for whoever reads the rows of the talk: after a purge, in a fork, and for a search.
      const [rows, found] = d.store.readTx((r) => [
        entriesFromRows(r, {
          ...{ threadId: id, after: 0, upTo: Number.MAX_SAFE_INTEGER, about: NO_LABELS },
        }),
        r.prepare(`SELECT m.blocks FROM messages m WHERE m.thread_id = ? AND ${SEEN}`).all([id]),
      ]);
      for (const read of [rows, found]) {
        assert.match(JSON.stringify(read), /Rome/);
        holds(JSON.stringify(read));
      }
      d.script.check();
    });

test('named.gone: when the sign-in of the one that was named is taken away later, its words still are for nobody else', async (t) => {
  const d = await threeModels(t, [by('main')]);
  d.script.script.answer = nothingToKeep;
  pause(d);
  const id = await d.thread();
  await says(d, id, NAMED, 'failed');
  // From here on the name leads nowhere, and only what the run has written down says whom it was for.
  await d.phone.change('DELETE', `/models/sign-ins/${ITS_ID}`, {});
  await says(d, id, ROME, 'succeeded');
  assert.deepEqual(talked(d), ['main']);
  assert.match(all(d), /Rome/);
  assert.doesNotMatch(all(d), /boat/);
  d.script.check();
});

const cut = (model: string): Turn => ({ expect: { model }, events: [{ cut: true }] });
const no = (model: string): Turn => ({ expect: { model }, events: [{ stop: 'refused' }] });
const lastRun = (d: WholeDaemon, id: string): string =>
  String(d.rows('SELECT id FROM runs WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1', id)[0]?.['id']);
const cardOf = (d: WholeDaemon, id: string, kind: string): { id: string; body: string } => {
  const [card] = d.rows(
    'SELECT id, body FROM cards WHERE thread_id = ? AND kind = ? ORDER BY rowid DESC LIMIT 1',
    ...[id, kind],
  );
  assert.ok(card, `a card of the kind ${kind}`);
  return { id: String(card['id']), body: String(card['body']) };
};
/** The owner taps on the notice of an order that broke, which is sent once more without a second message. */
async function tapsAgain(d: WholeDaemon, id: string): Promise<string> {
  const before = lastRun(d, id);
  const notice = cardOf(d, id, 'notice');
  assert.match(notice.body, /connection_broke/);
  await d.phone.answer(notice.id, { action: 'go_on' });
  const next = lastRun(d, id);
  assert.notEqual(next, before, 'the order is taken up by a run of its own');
  return d.settled(next);
}
const WORKING = "SELECT 1 FROM runs WHERE thread_id = ? AND state IN ('queued', 'running')";
const lastWords = (d: WholeDaemon): string =>
  String(d.rows('SELECT blocks FROM messages ORDER BY n DESC LIMIT 1')[0]?.['blocks']);

test('named.again: an order that broke is sent once more to the one that was named, and to nobody else', async (t) => {
  const d = await threeModels(t, [cut('grand-1'), by('grand-1'), by('main')]);
  d.script.script.answer = nothingToKeep;
  const id = await d.thread();
  await says(d, id, NAMED, 'failed');
  assert.equal(await tapsAgain(d, id), 'succeeded', d.script.faults.join('\n'));
  assert.deepEqual(talked(d), ['grand-1', 'grand-1']);
  assert.match(
    all(d, (s) => s.model === 'grand-1'),
    /boat/,
  );
  // It has answered now, so the words are a part of the talk.
  await says(d, id, ROME, 'succeeded');
  assert.match(
    all(d, (s) => s.model === 'main'),
    /boat/,
  );
  d.script.check();
});

const MEANWHILE: [string, (d: WholeDaemon) => unknown, RegExp][] = [
  ['its sign-in is paused', pause, /paused/],
  [
    'its sign-in is taken away',
    (d) => d.phone.change('DELETE', `/models/sign-ins/${ITS_ID}`, {}),
    /is not there any more/,
  ],
];
for (const [what, change, why] of MEANWHILE)
  test(`named.again: when ${what} before the order is sent once more, the owner is told and nobody is asked`, async (t) => {
    const d = await threeModels(t, [cut('grand-1'), by('main')]);
    d.script.script.answer = nothingToKeep;
    const id = await d.thread();
    await says(d, id, NAMED, 'failed');
    await change(d);
    assert.equal(await tapsAgain(d, id), 'failed');
    assert.match(lastWords(d), why);
    assert.deepEqual(talked(d), ['grand-1'], 'only the first time');
    const asked = d.script.seen.length;
    await says(d, id, ROME, 'succeeded');
    assert.doesNotMatch(d.script.seen.slice(asked).map(allOf).join('\n'), /boat/);
    d.script.check();
  });

/** Another sign-in, with a model that the same words name when the first one is gone. */
const NEAR = {
  ...{ id: 'C', label: 'A third key', slug: 'third', wire: 'openai' as const },
  model: 'grand-1-swift',
};
test('named.again: when the one that got the order is gone, one that the same name leads to by then is not asked for it', async (t) => {
  const d = await threeModels(t, [cut('grand-1'), by('grand-1-swift')], { signIns: [NEAR] });
  d.script.script.answer = nothingToKeep;
  const id = await d.thread();
  await says(d, id, NAMED, 'failed');
  await d.phone.change('DELETE', `/models/sign-ins/${ITS_ID}`, {});
  assert.equal(await tapsAgain(d, id), 'failed');
  assert.match(lastWords(d), /You asked for Grand 1, which is not there any more/);
  assert.deepEqual(talked(d), ['grand-1']);
  // Said anew, the same words are for the one that is there.
  await says(d, await d.thread(), NAMED, 'succeeded');
  assert.deepEqual(talked(d), ['grand-1', 'grand-1-swift']);
  d.script.check();
});

test('named.again: an order without a name goes to the model that the bot has by then', async (t) => {
  const d = await threeModels(t, [cut('main'), by('plain-1')]);
  d.script.script.answer = nothingToKeep;
  const id = await d.thread();
  await says(d, id, BOAT, 'failed');
  await keep(d, PLAIN);
  assert.equal(await tapsAgain(d, id), 'succeeded', d.script.faults.join('\n'));
  assert.deepEqual(talked(d), ['main', 'plain-1']);
  assert.match(
    all(d, (s) => s.model === 'plain-1'),
    /boat/,
  );
  d.script.check();
});

/** The owner taps on this model on the card under an order that was turned down. */
async function givesTo(d: WholeDaemon, id: string, model: string): Promise<string> {
  const card = cardOf(d, id, 'model_picker');
  const { options } = JSON.parse(card.body) as { options: { ref: JsonObject }[] };
  const other = options.find((o) => o.ref['model'] === model);
  assert.ok(other, card.body);
  await d.phone.answer(card.id, { action: 'set', ref: other.ref });
  return d.settled(lastRun(d, id));
}
const BUSY: ScriptError = { code: 'provider_capacity', retryAfterMs: 3_600_000 };

test('named.again: one that the named model turned down goes to another only when the owner taps on that one', async (t) => {
  const d = await threeModels(t, [no('grand-1'), no('grand-1'), by('main')]);
  d.script.script.answer = nothingToKeep;
  // Taken up without such a tap, it is for nobody else.
  const first = await d.thread();
  await says(d, first, NAMED, 'failed');
  const taken = d.store.tx((tx) => d.host.port('signals').takeUp(tx, lastRun(d, first)));
  assert.ok('runId' in taken);
  d.host.port('engine').notify(first);
  assert.notEqual(await d.settled(taken.runId), 'succeeded');
  assert.ok(talked(d).every((model) => model === 'grand-1'));

  const id = await d.thread();
  await says(d, id, NAMED, 'failed');
  assert.equal(await givesTo(d, id, 'main'), 'succeeded', d.script.faults.join('\n'));
  assert.equal(talked(d).at(-1), 'main');
  assert.match(
    all(d, (s) => s.model === 'main'),
    /boat/,
  );
  d.script.check();
});

/** The owner chooses these for the talk after an order was turned down, and has it sent once more. */
async function choosesFor(d: WholeDaemon, id: string, choice: JsonObject): Promise<() => Promise<string>> {
  d.later(10);
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  return () => {
    const taken = d.store.tx((tx) => d.host.port('signals').takeUp(tx, lastRun(d, id)));
    assert.ok('runId' in taken);
    d.host.port('engine').notify(id);
    return d.settled(taken.runId);
  };
}
// `main` is set up for the bot, so it stands behind whatever is chosen for a talk.
test('named.given: when the model that the owner taps on for a turned-down order cannot take it, nobody stands in for it', async (t) => {
  const d = await threeModels(t, [no('grand-1'), out('plain-1', BUSY)]);
  d.script.script.answer = nothingToKeep;
  const id = await d.thread();
  await says(d, id, NAMED, 'failed');
  assert.notEqual(await givesTo(d, id, 'plain-1'), 'succeeded');
  assert.deepEqual(talked(d), ['grand-1', 'plain-1']);
  d.script.check();
});

for (const isNamed of [true, false])
  test(`named.given: of several that the owner chooses after a refusal ${isNamed ? 'the first alone gets an order with a name' : 'the next one stands in for an order without a name'}`, async (t) => {
    const first = isNamed ? 'grand-1' : 'main';
    const next = isNamed ? [] : [by(NEAR.model)];
    const d = await threeModels(t, [no(first), out('plain-1', BUSY), ...next], { signIns: [NEAR] });
    d.script.script.answer = nothingToKeep;
    const id = await d.thread();
    await says(d, id, isNamed ? NAMED : BOAT, 'failed');
    const near = { profile: accountId(NEAR.id), provider: NEAR.slug, model: NEAR.model };
    const again = await choosesFor(d, id, fixed(PLAIN, near));
    assert.equal((await again()) === 'succeeded', !isNamed, d.script.faults.join('\n'));
    assert.deepEqual(talked(d), [first, 'plain-1', ...(isNamed ? [] : [NEAR.model])]);
    d.script.check();
  });

test('named.given: when the one that was chosen is paused by then, the owner is told and nobody is asked', async (t) => {
  const d = await threeModels(t, [no('grand-1')]);
  d.script.script.answer = nothingToKeep;
  const id = await d.thread();
  await says(d, id, NAMED, 'failed');
  const again = await choosesFor(d, id, fixed(PLAIN, main));
  pause(d);
  assert.equal(await again(), 'failed');
  assert.match(lastWords(d), /You asked for Plain 1, which is paused\. Nobody else was asked/);
  assert.deepEqual(talked(d), ['grand-1']);
  d.script.check();
});

const AGENT = `Use another key for this: ${BOAT}`;
/** Each model of an agent that was named may answer, so the order is lost only when it has broken with all three. */
const ALL_CUT: Turn[] = Array.from({ length: 3 }, (): Turn => ({ events: [{ cut: true }] }));
const ANSWERS: Turn = { events: [{ text: 'Here.' }, { stop: 'end' }] };
/** The first that the task picks, the last that was asked, and all of them in their order. */
async function asksAll(d: WholeDaemon, id: string): Promise<[string, string, string[]]> {
  await says(d, id, AGENT, 'failed');
  const asked = talked(d);
  assert.equal(new Set(asked).size, 3, asked.join());
  return [asked[0] ?? '', asked.at(-1) ?? '', asked];
}
test('named.again: an order for an agent goes to the very model that it went to before, whatever the task would pick by then', async (t) => {
  const d = await threeModels(t, [...ALL_CUT, ANSWERS, ANSWERS]);
  d.script.script.answer = nothingToKeep;
  const id = await d.thread();
  const [first, last, all] = await asksAll(d, id);
  assert.equal(await tapsAgain(d, id), 'succeeded', d.script.faults.join('\n'));
  assert.deepEqual(talked(d), [...all, last], 'the one that had it last has it again');
  // Said anew, the same words are for whom the task picks.
  await says(d, await d.thread(), AGENT, 'succeeded');
  assert.deepEqual(talked(d), [...all, last, first]);
  d.script.check();
});

/** The owner takes back what they chose last for this talk. */
async function takesBack(d: WholeDaemon, threadId: string): Promise<void> {
  const [last] = d.rows(
    "SELECT id FROM model_changes WHERE scope_id = ? AND state = 'applied' ORDER BY rowid DESC",
    threadId,
  );
  await d.phone.change('POST', '/models/everyone/undo', { id: String(last?.['id']) });
}
test('named.given: a model that was chosen after a refusal counts also once it is taken back, and one from before never does', async (t) => {
  const d = await threeModels(t, [by('main')]);
  d.script.script.answer = nothingToKeep;
  const id = await d.thread();
  await says(d, id, BOAT, 'succeeded');
  const order = d.store.readTx((r) => findRun(r, lastRun(d, id)));
  assert.ok(order);
  const given = () => d.store.readTx((r) => [givenTo(r, order)?.model ?? null, wasGiven(r, order)]);
  await choosesFor(d, id, fixed(PLAIN));
  d.later(10);
  d.store.tx((tx) => {
    noteDecline(tx, order.id, { declined: 'provider', ref: main, at: d.host.clock.now() });
  });
  assert.deepEqual(given(), [null, false]);
  d.later(10);
  await takesBack(d, id);
  assert.deepEqual(given(), [null, false], 'chosen before the refusal, and only taken back after it');

  await choosesFor(d, id, fixed(PLAIN));
  assert.deepEqual(given(), ['plain-1', true]);
  d.later(10);
  await takesBack(d, id);
  assert.deepEqual(given(), [null, true], 'nobody has the order now, and its first name opens nothing');
  d.script.check();
});

const LOOKS: Turn['events'] = [
  { stall_ms: 1_000 },
  { tool_call: { name: 'tool_search', args: { op: 'search', query: 'boats' } } },
  { stop: 'tool_calls' },
];
const ITS_OTHER = { profile: accountId('') };
// The one that the owner taps on is of the agent that the words of the order name, so those words alone would let it go on.
for (const [what, only, beside, goesOn] of [
  ['the bot is given another agent while it is at work, it is asked nothing more', ITS_OTHER, null, false],
  ['the talk is left to Automatic beside that, it is asked nothing more either', ITS_OTHER, 'left', false],
  ['the tap is taken back beside that, it is asked nothing more either', ITS_OTHER, 'undone', false],
  ['the bot is given the agent that it is of, it goes on', { profile: ITS_ID }, null, true],
] as const)
  test(`named.given: when a turned-down order was given to another model and ${what}`, async (t) => {
    const modelClock = new FakeClock();
    const turns: Turn[] = [...ALL_CUT, { events: LOOKS }, ...(goesOn ? [ANSWERS] : [])];
    const d = await threeModels(t, turns, { modelClock });
    d.script.script.answer = nothingToKeep;
    const id = await d.thread();
    const [other, last, all] = await asksAll(d, id);
    const of = (model: string) => ({ ...PLAIN, model });
    const at = d.host.clock.now();
    d.store.tx((tx) => {
      noteDecline(tx, lastRun(d, id), { declined: 'provider', ref: of(last), at });
    });
    const again = (await choosesFor(d, id, fixed(of(other))))();
    await until('the one that was tapped is asked', () => talked(d).length === all.length + 1);
    const run = d.store.readTx((r) => findRun(r, lastRun(d, id)));
    assert.ok(run);
    const choices = d.host.port('modelChoice');
    assert.equal(choices.mayWork(run, of(other)), true);

    await keep(d, only);
    if (beside === 'undone') {
      d.later(10);
      await takesBack(d, id);
    }
    if (beside === 'left') {
      d.later(10);
      const choice = { refs: [], mode: 'automatic' };
      await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
    }
    assert.equal(choices.mayWork(run, of(other)), goesOn, 'also for what is asked beside the answer');
    await modelClock.advance(1_000);
    assert.equal(await again, goesOn ? 'succeeded' : 'failed', d.script.faults.join('\n'));
    assert.deepEqual(talked(d), [...all, other, ...(goesOn ? [other] : [])]);
    if (!goesOn) assert.match(lastWords(d), /given another agent while it was at work/);
    d.script.check();
  });

test('named.again: when the agent is paused before its order is sent once more, the owner is told and nobody is asked', async (t) => {
  const d = await threeModels(t, [...ALL_CUT]);
  d.script.script.answer = nothingToKeep;
  const id = await d.thread();
  const [, last, all] = await asksAll(d, id);
  pause(d);
  assert.equal(await tapsAgain(d, id), 'failed');
  const its = last.replace('-', ' ');
  assert.match(
    lastWords(d),
    new RegExp(`You asked for ${its}, which is paused\\. Nobody else was asked`, 'i'),
  );
  assert.deepEqual(talked(d), all, 'nobody once more');
  d.script.check();
});

test('named.again: of an agent that was named only the model that had the order is asked again, or nobody', () => {
  const kind = (profile: string, model: string, vendor = 'acme'): KnownKind =>
    ({ ref: { provider: profile, model, profile }, vendor: { id: vendor } }) as unknown as KnownKind;
  const [one, sister] = [kind('a', 'x-1'), kind('a', 'x-2')];
  const [twin, foreign] = [kind('b', 'x-1'), kind('c', 'y-1', 'other')];
  const company = { within: { vendor: 'acme' } };
  const signIn = { within: { only: { profile: 'a' } } };
  const again = (found: typeof company | typeof signIn, known: KnownKind[], paused: KnownKind[] = []) =>
    asBefore(found, { name: 'acme', before: one.ref, known, paused });
  for (const found of [company, signIn]) {
    assert.deepEqual(again(found, [sister, twin, one]), { ref: one.ref, of: found.within });
    // Only its sister is left: that one has not been given these words.
    assert.match(JSON.stringify(again(found, [sister])), /refused.*X 1.*is not there any more/);
    assert.match(JSON.stringify(again(found, [sister], [one])), /refused.*X 1.*is paused/);
  }
  // A company has the same model at another account of it. A sign-in that was named is that one alone.
  assert.deepEqual(again(company, [sister, twin]), { ref: twin.ref, of: company.within });
  assert.match(JSON.stringify(again(signIn, [sister, twin])), /refused/);
  // What was asked beside the order, of somebody else, says nothing of whom it went to.
  const beside = { name: 'acme', before: foreign.ref, known: [one, foreign], paused: [] };
  assert.deepEqual(asBefore(company, beside), company);
});

const MAIL = 'Reply to this kind of mail: always in French.';
const IN_ITS_NOTE = /Decide what the owner means by:[^]*always in French/;
// Both wait beside a run that is at work, whose model is asked what such a sentence means.
for (const [what, words, next] of [
  ['and was said for another model is not', `Use grand 1 for this. ${MAIL}`, 'grand-1'],
  ['and was said for nobody alone is', MAIL, 'main'],
] as const)
  test(`named.teaching: a sentence that may teach ${what} in what the run at work is asked about tasks`, async (t) => {
    const modelClock = new FakeClock();
    const slow: Turn = {
      expect: { model: 'main' },
      events: [{ stall_ms: 1000 }, { text: 'Here.' }, { stop: 'end' }],
    };
    const d = await threeModels(t, [slow, by(next)], { modelClock });
    d.script.script.answer = nothingToKeep;
    const id = await d.thread();
    const runId = (await d.phone.send(id, ROME))['runId'] as string;
    await until('the first one is asked', () => talked(d).length === 1);
    const messageId = (await d.phone.send(id, words))['messageId'] as string;

    const { task } = await d.host.port('promptSources').volatile({ runId, input: [] });
    const { teaching } = d.host.port('tasks');
    if (next === 'main') assert.match(task, IN_ITS_NOTE);
    else {
      assert.doesNotMatch(task, /French/);
      await assert.rejects(teaching.write({ runId, messageIds: [messageId] }), { code: 'policy_blocked' });
    }
    await modelClock.advance(1000);
    await until('the second one is asked', () => talked(d).length === 2);
    assert.deepEqual(talked(d), ['main', next]);
    // The one that it was said for is asked about it.
    if (next !== 'main')
      assert.match(
        all(d, (s) => s.model === next),
        IN_ITS_NOTE,
      );
    await until('all of it is answered', () => d.rows(WORKING, id).length === 0);
    d.script.check();
  });

const AUTOMATIC: JsonObject = { refs: [], mode: 'automatic' };
for (const [what, choices, next] of [
  ['is left to Automatic', [AUTOMATIC], 'grand-1'],
  ['has a model chosen and is left to Automatic again', [fixed(main), AUTOMATIC], 'grand-1'],
  ['has no choice of its own any more', [fixed(main), null], 'grand-1'],
  ['has a model chosen', [fixed(main)], 'main'],
] as const)
  test(`named.again: after the named model has turned an order down and the talk ${what}, it goes to ${next}`, async (t) => {
    const d = await threeModels(t, [no('grand-1'), next === 'main' ? by('main') : no('grand-1')]);
    d.script.script.answer = nothingToKeep;
    const id = await d.thread();
    await says(d, id, NAMED, 'failed');
    for (const choice of choices) {
      d.later(10);
      // To leave the choice out is to take it away.
      const given = choice === null ? {} : { choice };
      await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, ...given });
    }
    const taken = d.store.tx((tx) => d.host.port('signals').takeUp(tx, lastRun(d, id)));
    assert.ok('runId' in taken);
    d.host.port('engine').notify(id);
    const ended = await d.settled(taken.runId);
    assert.equal(ended === 'succeeded', next === 'main', d.script.faults.join('\n'));
    const asked = talked(d);
    if (next === 'main') assert.deepEqual(asked, ['grand-1', 'main']);
    else
      assert.ok(
        asked.every((model) => model === 'grand-1'),
        asked.join(),
      );
  });

test('named.code: work that code has learned to do is not done by it for somebody else who was named', async (t) => {
  const offered: string[] = [];
  const d = await threeModels(t, [by('main'), by('grand-1')], {
    swap: (m) =>
      m.name !== 'agent-loop'
        ? m
        : {
            ...m,
            wire(h) {
              m.wire(h);
              registerCodeWork('of_the_test', ({ words }) => {
                offered.push(words);
                return Promise.resolve(null);
              });
            },
          },
  });
  d.script.script.answer = nothingToKeep;
  await says(d, await d.thread(), BOAT, 'succeeded');
  assert.equal(offered.length, 1, 'code is asked before a model');
  await says(d, await d.thread(), NAMED, 'succeeded');
  assert.equal(offered.length, 1, 'the owner has said who is to answer');
  assert.deepEqual(talked(d), ['main', 'grand-1']);
  d.script.check();
});
