import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../../daemon/src/clock.ts';
import { type Turn, ScriptedProvider } from '../../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { type KeepReport, playKeep } from '../../live/memory/keep.ts';

const nothing: Turn = { events: [{ text: '{"items":[]}' }, { stop: 'end' }] };

/** The live run against a provider on loopback that finds nothing, reached with the adapter that ships. */
async function play(t: TestContext, capMicro: number): Promise<KeepReport> {
  const limits = { contextTokens: 200_000, maxOutputTokens: 16_000 };
  const model = { provider: 'fake', model: 'small', ...limits, capabilities: [], cacheMinTokens: 1_024 };
  const turns = Array.from({ length: 25 }, () => nothing);
  const script = new ScriptedProvider({ models: [{ ...model, tokensPerByte: 1 / 3.5 }], turns }, systemClock);
  const server = await wireServer(t, { script, clock: systemClock, provider: { openai: 'fake' } });
  const spec = {
    ...{ slug: 'fake', wire: 'openai' as const, baseUrl: server.baseUrl('openai') },
    ...{ roles: { background: 'small' }, prices: { small: [0.1, 0.5] as [number, number] } },
    models: [{ id: 'small', ...limits, capabilities: [], efforts: [] }],
  };
  return playKeep(t, { spec, key: 'a-key-of-the-test', capMicro, suites: ['said'], seed: 7 });
}

test('memory.live: the lines of the set reach the writer through the model layer, and are judged', async (t) => {
  const r = await play(t, 1_000_000);
  assert.equal(r.trouble, undefined);
  assert.equal(r.model, 'small');
  assert.ok(r.requests >= 10 && r.costMicro > 0, JSON.stringify(r));
  // A writer that finds nothing is right only about what should not become a row.
  const [said] = r.figures;
  assert.ok(said !== undefined && said.got > 0 && said.got < said.of, JSON.stringify(said));
});

test('memory.live: the cap stops the spending, and what is unfinished has no figure', async (t) => {
  const r = await play(t, 500);
  assert.ok(r.trouble !== undefined);
  assert.deepEqual(r.figures, []);
  assert.ok(r.costMicro <= 500);
});
