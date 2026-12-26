import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { FakeClock } from '../../../daemon/test/support/fake-clock.ts';
import { ScriptedProvider, type Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { fake } from '../../../daemon/test/support/temp-store.ts';
import { liveLab } from '../../live/models/lab.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { PROVIDERS } from '../../live/models/providers.ts';
import { STEPS, loadOf, passed, playCatch, table } from '../../live/vault/catch.ts';
import type { Step4 } from '../../vault-intake/gone.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const catches = (quote: string): Turn => ({
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: { name: 'vault_catch', operation: 'catch', args: { quote } },
      },
    },
    { stop: 'tool_calls' },
  ],
});
const other: Turn = {
  events: [{ tool_call: { name: 'web_search', args: { query: 'x' } } }, { stop: 'tool_calls' }],
};

const said = (...texts: string[]): Step4['said'] => texts.map((text) => ({ role: 'owner', text }));
const LIST: Step4[] = [
  {
    id: 'a',
    said: said('they know me there as candlelight'),
    values: 1,
    missed: ['candlelight'],
    isWrong: false,
  },
  {
    id: 'b',
    said: said('the shed lock', 'its seven and then 163'),
    values: 2,
    missed: ['163'],
    isWrong: false,
  },
  { id: 'c', said: said('remind me of the paper lantern'), values: 0, missed: [], isWrong: false },
  { id: 'd', said: said('gate is [vault: Gate]'), values: 1, missed: [], isWrong: false },
];

async function play(t: TestContext, turns: Turn[], cap = 5) {
  const clock = new FakeClock();
  const limits = { contextTokens: 200_000, maxOutputTokens: 8_000 };
  const model = { provider: 'fake', model: 'main', ...limits, capabilities: [], bindsHistory: false };
  const script = new ScriptedProvider({ models: [model], turns }, clock);
  const server = await wireServer(t, { script, clock, provider: { anthropic: 'fake' } });
  const ledger = new Ledger({ capMicro: cap * 1_000_000, warnMicro: 5_000_000, warn: () => {} });
  const spec = {
    ...{ slug: 'fake', wire: 'anthropic' as const, baseUrl: server.baseUrl('anthropic') },
    ...{ prices: { main: [2, 10] as [number, number] }, roles: { main: 'main' } },
    models: [{ id: 'main', ...limits, capabilities: [], efforts: [] }],
  };
  const lab = await liveLab(t, { spec, key: fake('key-', 40, 1), ledger });
  assert.ok(lab.roles.main !== undefined);
  const report = await playCatch(lab, lab.roles.main, LIST);
  return { report, asked: server.calls().filter((c) => c.method === 'POST') };
}

test('vault.live: what the model hands to vault_catch counts, with the prompt and the tool that ship', async (t) => {
  const { report, asked } = await play(t, [
    ...[catches('candlelight'), says('It is kept.')],
    ...[other, catches('163'), says('Done.')],
    ...[says('I will.'), says('Good.')],
  ]);
  assert.deepEqual([report.missed.before, report.missed.after], [['a', 'b'], []], table([report]));
  assert.deepEqual([report.asked, report.values, report.clean, report.wrong.after], [4, 4, 1, []]);
  assert.equal(passed(report), true);
  assert.match(asked[0]?.body ?? '', /`vault_catch`, operation `catch`/);
  assert.match(asked[1]?.body ?? '', /they know me there as \[vault: Note\]/);
  assert.doesNotMatch(asked[1]?.body ?? '', /candlelight/);
  assert.match(asked[3]?.body ?? '', /does not work at the moment/);
});

test('vault.live: a miss, a clean message that loses words and a run that stops early are no pass', async (t) => {
  const { report } = await play(t, [
    ...[says('Nice.'), catches('no such words'), says('Hm.')],
    ...[catches('paper lantern'), says('It is kept.'), says('Good.')],
  ]);
  assert.deepEqual([report.missed.after, report.wrong.after, report.asked], [['a', 'b'], ['c'], 4]);
  assert.equal(passed(report), false);
  const broke = await play(t, [says('Nice.')], 0.02);
  assert.ok(broke.report.trouble !== undefined && broke.report.asked < 4);
  assert.equal(passed(broke.report), false);
});

test('vault.live: the recorded messages are the hard ones as steps 1 to 4 leave them', async () => {
  assert.ok(STEPS.length > 250);
  for (const m of STEPS) {
    const last = m.said.at(-1);
    assert.equal(last?.role, 'owner');
    // What is said to be left has to stand there, or nobody could find it.
    for (const left of m.missed)
      assert.ok(
        left.split(/\s+/).every((word) => last.text.includes(word)),
        m.id,
      );
    assert.ok(m.missed.length <= m.values && !(m.isWrong && m.values > 0), m.id);
  }
  const { requests, cachedRead } = await loadOf();
  // Asked is only where the answer can change something.
  assert.ok(requests > 100 && requests < STEPS.length && cachedRead > 0);
});

test('vault.live: providers that spend their share and break off stay under the cap together, and what they cost is said', () => {
  const [cap, here] = [5, import.meta.dirname];
  const keys = PROVIDERS.map((p): [string, string] => [`XINU_LIVE_${p.slug.toUpperCase()}_KEY`, 'none']);
  const ran = spawnSync(
    process.execPath,
    [`--import=${join(here, 'support/spending-lab.ts')}`, join(here, '../../live/vault/catch.live.ts')],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...Object.fromEntries(keys),
        XINU_LIVE_CAP_DOLLARS: String(cap),
        XINU_LIVE_ONLY: 'all',
      },
    },
  );
  const spent = [...ran.stdout.matchAll(/^spent (\w+) (\d+)$/gm)].map(([, slug = '', micro]) => ({
    ...{ slug, micro: Number(micro) },
  }));
  assert.equal(spent.length, PROVIDERS.length, ran.stderr);
  const sum = spent.reduce((n, s) => n + s.micro, 0);
  assert.ok(sum > 0 && sum <= cap * 1_000_000, `${sum / 1_000_000} dollars under a cap of ${cap}`);
  for (const { slug, micro } of spent)
    assert.match(
      ran.stdout,
      new RegExp(`^${slug}, none: .* ${(micro / 1_000_000).toFixed(3)} dollars, TypeError$`, 'm'),
    );
  assert.equal(ran.status, 1);
});
