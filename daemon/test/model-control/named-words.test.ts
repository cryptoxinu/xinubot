import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { entriesFromRows } from '../../src/runtime/input.ts';
import { SEEN } from '../../src/tools/session-search/index.ts';
import { signed } from '../support/engine-start.ts';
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
const keep = (d: WholeDaemon, only: typeof PLAIN | null): Promise<unknown> =>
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
