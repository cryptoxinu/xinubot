import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Wire } from '../../../daemon/src/models/types.ts';
import { systemClock } from '../../../daemon/src/clock.ts';
import {
  type Beat,
  type ScriptEvent,
  ScriptedProvider,
  type Seen,
  type Turn,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { type TraceReport, passedAll, playTrace, table } from '../../live/runtime/trace.ts';

const answer: Turn = { events: [{ text: 'ready' }, { stop: 'end' }] };
const call: Turn = {
  events: [{ tool_call: { name: 'look', args: { op: 'read' } } }, { stop: 'tool_calls' }],
};

/**
 * The server states one fresh token when an answer starts. When all of the input is cached none is left at the end, and
 * the client takes no bill from a count that went down.
 */
class Provider extends ScriptedProvider {
  override play(seen: Seen): Beat[] {
    return super
      .play(seen)
      .map((b) =>
        b.type === 'end' && b.usage !== null
          ? { ...b, usage: { ...b.usage, input: Math.max(1, b.usage.input) } }
          : b,
      );
  }
}

/** The trace against a scripted provider on loopback, reached with the adapter that ships. */
async function play(
  t: TestContext,
  o: { wire?: Wire; caches?: boolean; usage?: ScriptEvent; capMicro?: number; turns?: Turn[] },
): Promise<{ report: TraceReport; script: ScriptedProvider }> {
  const { wire = 'anthropic', caches = true } = o;
  const limits = { contextTokens: 200_000, maxOutputTokens: 16_000 };
  const capabilities = caches ? ['cache' as const] : [];
  const all = o.turns ?? [answer, ...Array.from({ length: 10 }, () => [call, call, answer]).flat()];
  const turns = all.map(({ events }) => ({ events: o.usage === undefined ? events : [o.usage, ...events] }));
  const model = { provider: 'fake', model: 'main', ...limits, capabilities, cacheMinTokens: 1_024 };
  const script = new Provider({ models: [{ ...model, tokensPerByte: 1 / 3.5 }], turns }, systemClock);
  const server = await wireServer(t, { script, clock: systemClock, provider: { [wire]: 'fake' } });
  const spec = {
    ...{ slug: 'fake', wire, baseUrl: server.baseUrl(wire), roles: { main: 'main' } },
    models: [{ id: 'main', ...limits, capabilities: ['cache' as const], efforts: [] }],
    prices: { main: [3, 15] as [number, number] },
  };
  const report = await playTrace(t, { spec, key: 'a-key-of-the-test', capMicro: o.capMicro ?? 5_000_000 });
  return { report, script };
}

test('cache-share: the ten warm turns pass on a provider that caches, and print their shares', async (t) => {
  const { report, script } = await play(t, {});
  script.check();
  console.log(table([report]));
  assert.equal(report.verdict, 'pass');
  assert.equal(report.shares.length, 10);
  assert.equal(report.requests, 31);
  assert.ok(passedAll([report]));
});

test('cache-share: a provider without a cache fails', async (t) => {
  const { report } = await play(t, { caches: false });
  assert.equal(report.verdict, 'fail');
  assert.ok(!passedAll([report]));
});

test('cache-share: a server that states no counts is unknown, and fails nobody', async (t) => {
  const { report } = await play(t, {
    wire: 'openai_compatible',
    usage: { usage: 'omit' },
    // Without counts each request is billed at its worst.
    capMicro: 50_000_000,
  });
  assert.equal(report.verdict, 'unknown', JSON.stringify(report));
  assert.match(table([report]), /unknown/);
  assert.ok(passedAll([report]));
});

test('cache-share: the cap stops the spending, and an unfinished trace is no pass', async (t) => {
  const { report } = await play(t, { capMicro: 200_000 });
  assert.equal(report.verdict, 'incomplete');
  assert.ok(report.costMicro <= 200_000, String(report.costMicro));
  assert.ok(!passedAll([report]));
  assert.ok(!passedAll([]));
});
