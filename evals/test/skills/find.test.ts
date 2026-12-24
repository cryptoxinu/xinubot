import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { TOOL_ORDER } from '../../../daemon/src/tools/tool-order.ts';
import { FakeClock } from '../../../daemon/test/support/fake-clock.ts';
import { ScriptedProvider, type Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { fake } from '../../../daemon/test/support/temp-store.ts';
import { liveLab } from '../../live/models/lab.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { SENTENCES, type Said, askAll, passed, table, tokensOf } from '../../live/skills/find.ts';
import { PLANNED_NAMES, requestTools } from '../../live/skills/tools.ts';

const load = (name: string): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { name: 'skill', operation: 'load', args: { name } } } },
    { stop: 'tool_calls' },
  ],
});
const talk: Turn = { events: [{ text: 'Sure.' }, { stop: 'end' }] };
const perfect = ({ find }: Said): Turn => (find === null ? talk : load(find));

async function ask(t: TestContext, answer: (s: Said, i: number) => Turn, sentences = SENTENCES, cap = 5) {
  const clock = new FakeClock();
  const limits = { contextTokens: 200_000, maxOutputTokens: 8_000 };
  const model = { provider: 'fake', model: 'main', ...limits, capabilities: [], bindsHistory: false };
  const script = new ScriptedProvider({ models: [model], turns: sentences.map(answer) }, clock);
  const server = await wireServer(t, { script, clock, provider: { anthropic: 'fake' } });
  const ledger = new Ledger({ capMicro: cap * 1_000_000, warnMicro: 5_000_000, warn: () => {} });
  const spec = {
    ...{ slug: 'fake', wire: 'anthropic' as const, baseUrl: server.baseUrl('anthropic') },
    ...{ prices: { main: [2, 10] as [number, number] }, roles: { main: 'main' } },
    models: [{ id: 'main', ...limits, capabilities: [], efforts: [] }],
  };
  const lab = await liveLab(t, { spec, key: fake('key-', 40, 1), ledger });
  assert.ok(lab.roles.main !== undefined);
  return { report: await askAll(lab, lab.roles.main, sentences), calls: server.calls() };
}

test('skills.live_set: a model that finds each skill passes, and what it gets is the prompt that ships', async (t) => {
  const { report, calls } = await ask(t, perfect);
  assert.equal(passed(report), true, table([report]));
  assert.deepEqual([report.asked, report.right, report.quiet], [64, report.meant, report.none]);
  assert.equal(calls.length, 64);
  for (const c of calls.slice(0, 1)) {
    const { tools } = JSON.parse(c.body) as { tools: { name: string; description: string }[] };
    assert.deepEqual(
      tools.map((x) => x.name),
      [...TOOL_ORDER],
    );
    assert.ok(
      tools.every((x) => x.description.length > 20),
      'each says what it is for',
    );
  }
  assert.ok(calls.every((c) => c.body.includes('Ways to do things, written for you')));
  assert.ok(calls.some((c) => c.body.includes('Perhaps meant: award-fares')));
  console.log(`the live set sends about ${await tokensOf()} tokens to each model`);
});

test('skills.live_tools: a tool that is built is shown as it is, and no longer from the list of planned ones', async (t) => {
  const { host } = await wholeDaemon(t, []);
  const real = new Map(
    host
      .port('toolRegistry')
      .all()
      .map((x) => [x.name, x]),
  );
  assert.deepEqual(
    PLANNED_NAMES.filter((name) => real.has(name)),
    [],
  );
  for (const shown of requestTools()) {
    const tool = real.get(shown.name);
    if (tool === undefined) continue;
    assert.equal(shown.description, tool.description, shown.name);
    assert.deepEqual(Object.keys(shown.operations), Object.keys(tool.operations), shown.name);
  }
});

test('skills.live_set: wrong skills, loads that nobody asked for and a missing answer fail', async (t) => {
  const wrong = await ask(t, (s, i) => (i < 6 ? load('no-such') : perfect(s)));
  assert.deepEqual([wrong.report.another, passed(wrong.report)], [6, false]);
  const eager = await ask(t, (s) => load(s.find ?? 'travel-planning'));
  assert.deepEqual([eager.report.quiet, passed(eager.report)], [0, false]);
  const broke = await ask(t, perfect, SENTENCES, 0.05);
  assert.ok(broke.report.trouble !== undefined && broke.report.asked < 64);
  assert.equal(passed(broke.report), false);
});
