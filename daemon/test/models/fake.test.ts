import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { AdapterLoader } from '../../src/models/wire.ts';
import type { CanonicalMessage, ModelEvent } from '../../src/models/types.ts';
import { type Lab, dayPrice, errorOf, modelLab, refOf, textOf, user } from '../support/model-lab.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { inProcess } from '../support/scripted-provider/in-process.ts';
import { type Script, ScriptedProvider, type Seen } from '../support/scripted-provider/script.ts';
import { freePort, program } from '../support/program.ts';
import { tempRoot } from '../support/temp-store.ts';
import { says, settings } from '../support/two-providers.ts';

const CLASSES = ['strong', 'main', 'background'] as const;
const LIFE = 5 * 60_000;

/** The scripted provider without HTTP, with its three price classes. */
async function inside(t: TestContext, script: Script): Promise<Lab & { played: ScriptedProvider }> {
  let load: AdapterLoader | null = null;
  const lab = await modelLab(
    t,
    { models: [], turns: [] },
    {
      load: (wire) => (load ?? assert.fail('no script'))(wire),
    },
  );
  const played = new ScriptedProvider(script, lab.clock);
  load = inProcess({ script: played, clock: lab.clock });
  lab.server.catalogue = 500; // the models come from the settings
  lab.profile('fake', 'anthropic', {
    models: script.models.map((m) => ({ ...settings(m.model), capabilities: m.capabilities })),
  });
  lab.allow('personal', 'fake', { models: script.models.map((m) => m.model) });
  for (const m of CLASSES) lab.price('fake', m, dayPrice(m));
  await lab.ready(0);
  return Object.assign(lab, { played });
}
const usageOf = (events: ModelEvent[]) => events.find((e) => e.type === 'usage');

test('fake.script: a script from a file plays its turns, and one that does not fit names the turn', async (t) => {
  const read = (): Script =>
    JSON.parse(readFileSync(join(import.meta.dirname, '..', 'scripts', 'files-turn.json'), 'utf8')) as Script;
  const lab = await inside(t, read());
  const tools = [{ name: 'files', description: 'Files', parameters: { type: 'object' } }];
  const chain = [
    { provider: 'fake', model: 'strong' },
    { provider: 'fake', model: 'main' },
  ];
  const first = lab.ask({ chain, tools });
  for (let i = 0; i < 20; i++) await lab.clock.advance(0);
  await lab.clock.advance(5_000);
  const events = await first;
  assert.equal(textOf(events), 'Hi there');
  const made = events.filter((e) => e.type === 'tool_call').map((e) => e.args);
  assert.deepEqual(made, [{ op: 'list' }, { invalid: '{broken' }]);
  const second = await lab.ask({ chain, tools });
  assert.equal(textOf(second), 'Two files');
  assert.equal(refOf(second)?.model, 'main');
  lab.played.check();
  lab.gate.check();

  const other = await inside(t, read());
  await other.ask({ chain, tools: [], messages: [user('something else')] });
  assert.throws(() => other.played.check(), /turn 1: expected a last text with "hello", got something else/);
  const none = new ScriptedProvider({ ...read(), turns: [says('unplayed')] }, lab.clock);
  assert.throws(() => none.check(), /1 turns/);
});

test('fake.too_early: a request before its turn is there is a fault, and the turn is played all the same', () => {
  const models = [{ provider: 'fake', model: 'main', contextTokens: 200_000, capabilities: [] }];
  const played = new ScriptedProvider({ models, turns: [] }, new FakeClock());
  const seen: Seen = {
    ...{ provider: 'fake', model: 'main', key: null, head: [], blocks: [], tools: [], effort: null },
    ...{ schema: null, maxOutput: 1000, explicit: false, tellsWrites: false },
  };
  const early = /turn 1: the script has no such turn/;
  assert.throws(() => played.play(seen), early);
  played.add(says('later'));
  assert.throws(() => played.check(), early);
  assert.equal(played.left, 1);
  assert.deepEqual(played.play(seen)[0], { type: 'text', index: 0, chunks: ['later'] });
  assert.equal(played.left, 0);
});

test('fake.cache_life: an entry read at 4:59 lives on, and one left for 5:01 is written again', async (t) => {
  for (const model of CLASSES) {
    const models = [{ provider: 'fake', model, contextTokens: 200_000, capabilities: ['cache' as const] }];
    const lab = await inside(t, { models, turns: [] });
    const system = [{ text: 's'.repeat(40_000), cacheMark: true as const }];
    const go = async (messages: CanonicalMessage[]) => {
      lab.played.add({ events: [{ text: 'x'.repeat(400) }, { stop: 'end' }] });
      const u = usageOf(await lab.ask({ chain: [{ provider: 'fake', model }], system, messages }));
      assert.ok(u !== undefined);
      return u;
    };
    const price = dayPrice(model);
    const cost = (tokens: number, kind: 'write' | 'cached' | 'input' | 'output'): number =>
      Math.ceil((tokens * (price[kind] ?? 0)) / 1_000_000);
    const question = [user('q'.repeat(400))];
    const written = await go(question);
    assert.deepEqual([written.usage.cacheWrite, written.usage.cachedRead], [10_000, 0]);
    const rest = cost(written.usage.input, 'input') + cost(100, 'output');
    assert.equal(written.costMicro, cost(10_000, 'write') + rest);
    for (let n = 0; n < 3; n++) {
      await lab.clock.advance(LIFE - 1_000);
      const read = await go(question);
      assert.deepEqual([read.usage.cacheWrite, read.usage.cachedRead], [0, 10_000]);
      assert.equal(read.costMicro, cost(10_000, 'cached') + rest);
    }
    await lab.clock.advance(LIFE + 1_000);
    assert.equal((await go(question)).usage.cacheWrite, 10_000);
    // A mark further on writes only what is new.
    const grown = await go([{ ...user('q'.repeat(400)), cacheMark: true }]);
    assert.equal(grown.usage.cachedRead, 10_000);
    assert.ok(grown.usage.cacheWrite > 0 && grown.usage.cacheWrite < 200);
    lab.played.check();
  }
});

test('fake.binds_history: an edited history is refused with provider state and accepted without', async (t) => {
  const models = [
    {
      provider: 'fake',
      model: 'strong',
      contextTokens: 200_000,
      capabilities: ['reasoning' as const],
      bindsHistory: true,
    },
  ];
  const lab = await inside(t, {
    models,
    turns: [{ events: [{ think: 'hm' }, { text: 'yes' }, { stop: 'end' }] }],
  });
  const chain = [{ provider: 'fake', model: 'strong' }];
  const events = await lab.ask({ chain, messages: [user('one')] });
  const state = events.find((e) => e.type === 'opaque')?.block;
  assert.ok(state !== undefined);
  const said = { type: 'text' as const, text: 'yes' };
  const go = async (first: string, withState: boolean): Promise<ModelEvent[]> => {
    lab.played.add(says('fine'));
    const answer: CanonicalMessage = { role: 'assistant', content: withState ? [state, said] : [said] };
    return lab.ask({ chain, messages: [user(first), answer, user('two')] });
  };
  assert.equal(textOf(await go('one', true)), 'fine');
  assert.equal(errorOf(await go('ONE', true))?.code, 'invalid_argument');
  assert.equal(textOf(await go('ONE', false)), 'fine');
});

test('models.started: the real program starts the model layer without a key, a network or a wait', async (t) => {
  const p = program(t, tempRoot(t), await freePort());
  assert.match(await p.says('"module":"models"'), /"module\.ready"/);
  assert.ok(!p.lines.some((l) => l.includes('module.off')));
});
