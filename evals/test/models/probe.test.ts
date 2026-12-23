import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ModelInfo, Wire } from '../../../daemon/src/models/types.ts';
import { FakeClock } from '../../../daemon/test/support/fake-clock.ts';
import { ScriptedProvider } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type WireServer, wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { codeIs, fake } from '../../../daemon/test/support/temp-store.ts';
import { cacheFake } from '../../live/models/cache.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { asksFake } from '../../live/models/raw.ts';
import {
  type Part,
  type ProviderReport,
  type RunOptions,
  passed,
  runAll,
  table,
} from '../../live/models/run.ts';

const WIRES: readonly Wire[] = ['anthropic', 'openai', 'google', 'openai_compatible'];
const EFFORTS = ['low', 'medium', 'high'] as const;

/** The whole probe against the scripted provider on loopback. */
async function probe(
  t: TestContext,
  wire: Wire,
  o: { parts: Part[]; capMicro?: number; spoil?: string } & Partial<Pick<RunOptions, 'roles'>>,
): Promise<{
  report: ProviderReport;
  server: WireServer;
  ledger: Ledger;
  script: ScriptedProvider;
  key: string;
}> {
  const clock = new FakeClock();
  const model = {
    ...{ provider: 'fake', model: 'main', contextTokens: 200_000, maxOutputTokens: 8_000 },
    ...{ capabilities: ['images', 'cache', 'reasoning'] as ModelInfo['capabilities'], bindsHistory: false },
  };
  const script = new ScriptedProvider({ models: [model], turns: [] }, clock);
  const names = Object.fromEntries(WIRES.map((w) => [w, 'fake'])) as Record<Wire, string>;
  const server = await wireServer(t, { script, clock, provider: names });
  const key = fake('key-', 40);
  const ledger = new Ledger({ capMicro: o.capMicro ?? 50_000_000, warnMicro: 40_000_000, warn: () => {} });
  const { capabilities, contextTokens, maxOutputTokens } = model;
  const [report] = await runAll({
    ...{ t, ledger, parts: o.parts, roles: o.roles ?? ['background'], quietMinutes: [4, 10], salt: 'a test' },
    providers: [
      {
        ...{ key },
        spec: {
          ...{ slug: 'fake', wire, baseUrl: server.baseUrl(wire), prices: { main: [2, 10] } },
          models: [{ id: 'main', contextTokens, maxOutputTokens, capabilities, efforts: [...EFFORTS] }],
        },
      },
    ],
    pause: (minutes) => clock.advance(minutes * 60_000),
    tell: () => {},
    before(_lab, what, m) {
      // A try that failed may have left turns behind.
      script.script.turns.length -= script.left;
      if (what === 'raw') script.add(...asksFake(wire, m));
      else if (what === 'cache') script.add(...cacheFake(m, 2));
      else if (what.id === o.spoil) script.add({ events: [{ text: 'nonsense' }, { stop: 'end' }] });
      else script.add(...what.fake(m));
    },
  });
  assert.ok(report !== undefined);
  return { report, server, ledger, script, key };
}

for (const wire of WIRES) {
  test(`probe.passes: every case can pass on ${wire}, and the results hold no key`, async (t) => {
    const { report, server, ledger, script, key } = await probe(t, wire, {
      parts: ['contract', 'study', 'cache'],
    });
    assert.equal(passed([report]), true, table([report]));
    assert.equal(script.left, 0);
    const ids = report.rows.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ['B01', 'B05', 'H01', 'H02', 'O01', 'O04', 'K01', 'K02', 'S01'])
      assert.ok(ids.includes(id));
    assert.equal(ledger.requests, server.calls().length);
    const cache = report.cache;
    assert.ok(cache !== undefined && 'shares' in cache);
    assert.equal(cache.verdict, 'pass');
    // Four quiet minutes keep the fake's cache, ten do not.
    assert.ok((cache.quiet['4 minutes'] ?? 0) > 0.7);
    assert.equal(cache.quiet['10 minutes'], 0);
    assert.ok(!JSON.stringify(report).includes(key));
  });
}

test('probe.fails: a case that never passes is tried three times and fails the run', async (t) => {
  const { report } = await probe(t, 'openai', { parts: ['contract'], spoil: 'B02' });
  const row = report.rows.find((r) => r.id === 'B02');
  assert.deepEqual([row?.result, row?.tries], ['fail', ['fail', 'fail', 'fail']]);
  assert.equal(report.rows.filter((r) => r.result === 'fail').length, 1, table([report]));
  assert.equal(passed([report]), false);
});

test('probe.cap: at the cap nothing more is sent, and what was not run is told', async (t) => {
  const { report, server, ledger } = await probe(t, 'openai', { parts: ['contract'], capMicro: 60_000 });
  assert.equal(ledger.full, true);
  assert.ok(ledger.spentMicro <= 60_000);
  assert.equal(ledger.requests, server.calls().length);
  assert.ok(report.rows.some((r) => r.result === 'not run'));
  assert.equal(passed([report]), false);
});

test('ledger.cap: the worst cost of what is under way counts, and a ticket is settled once', () => {
  const told: string[] = [];
  const ledger = new Ledger({ capMicro: 100, warnMicro: 80, warn: (w) => told.push(w) });
  const first = ledger.reserve(60);
  assert.throws(() => ledger.reserve(50), codeIs('out_of_budget'));
  ledger.settle(first, 10);
  const second = ledger.reserve(90);
  ledger.settle(second, 75);
  assert.equal(told.length, 1);
  assert.throws(() => ledger.settle(second, 75));
  assert.throws(() => ledger.reserve(Number.NaN), codeIs('price_unknown'));
});
