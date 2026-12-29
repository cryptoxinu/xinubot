import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { PREFIX_CAP } from '../../../daemon/src/prompt/assemble.ts';
import { FakeClock } from '../../../daemon/test/support/fake-clock.ts';
import { type ScriptEvent, ScriptedProvider } from '../../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { fake } from '../../../daemon/test/support/temp-store.ts';
import { liveLab } from '../../live/models/lab.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { countPrefix, mainOf, passed, table } from '../../live/prefix/count.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { runsFor, sharesOf } from '../../live/skills/share.ts';
import { keptSetLoad } from '../../live/skills/set.ts';
import { MEANINGS } from '../../src/tasks/meanings.ts';
import { LIVE, capOf, estimate, ownerLoad, planOf, tasksLoad, toldLoad, traceLoad } from '../../src/live.ts';

async function lab(t: TestContext, more: ScriptEvent[], o: { cap?: number; priced?: boolean } = {}) {
  const clock = new FakeClock();
  const limits = { contextTokens: 200_000, maxOutputTokens: 8_000 };
  const model = { provider: 'fake', model: 'main', ...limits, capabilities: [], bindsHistory: false };
  const turns = [{ events: [...more, { text: 'Yes.' }, { stop: 'end' as const }] }];
  const script = new ScriptedProvider({ models: [model], turns }, clock);
  const server = await wireServer(t, { script, clock, provider: { anthropic: 'fake' } });
  const ledger = new Ledger({
    ...{ capMicro: (o.cap ?? 5) * 1_000_000, warnMicro: 5_000_000, warn: () => undefined },
  });
  const prices = o.priced === false ? {} : { prices: { main: [2, 10] as [number, number] } };
  const spec = {
    ...{ slug: 'fake', wire: 'anthropic' as const, baseUrl: server.baseUrl('anthropic'), ...prices },
    ...{ roles: { main: 'main' }, models: [{ id: 'main', ...limits, capabilities: [], efforts: [] }] },
  };
  const made = await liveLab(t, { spec, key: fake('key-', 40, 1), ledger });
  return { made, ledger, posts: () => server.calls().filter((r) => r.method === 'POST').length };
}

test('prefix.live: the provider’s own count decides, over all that it calls input', async (t) => {
  const count = (input: number): ScriptEvent[] => [
    { usage: { input, cachedRead: 100, cacheWrite: 900, output: 3 } },
  ];
  const { made } = await lab(t, count(5_900));
  const r = await countPrefix(made, mainOf(made));
  assert.ok(r.estimate <= PREFIX_CAP && r.estimate > PREFIX_CAP - 100, String(r.estimate));
  assert.ok((r.counted ?? 0) > 6_890 && (r.counted ?? 0) <= 6_900, String(r.counted));
  assert.ok(passed(r));
  assert.ok(r.costMicro > 0);

  assert.ok(!passed({ ...r, counted: PREFIX_CAP + 1 }));
  assert.match(table([{ ...r, counted: PREFIX_CAP + 1 }]), /over the cap/);
  assert.ok(!passed({ ...r, counted: null }), 'silence is no pass');
  assert.match(table([{ ...r, counted: null }]), /unknown/);
});

test('cap.stops: nothing leaves once the worst case could pass the cap, and nothing without a price', async (t) => {
  const small = await lab(t, [], { cap: 0.001 });
  const over = await countPrefix(small.made, mainOf(small.made)).catch((e: unknown) => e as Error);
  assert.ok(over instanceof Error || !passed(over));
  assert.equal(small.posts(), 0);
  assert.equal(small.ledger.full, true);
});
test('cap.stops: a model without a price is not run', async (t) => {
  const free = await lab(t, [], { priced: false });
  const r = await (async () => countPrefix(free.made, mainOf(free.made)))().catch((e: unknown) => e as Error);
  assert.ok(r instanceof Error || !passed(r));
  assert.equal(free.posts(), 0);
});

test('live.estimate: what a suite costs is told before it runs, and a price that is not known is said to be none', async () => {
  const all = estimate(traceLoad());
  assert.deepEqual(
    all.map((e) => e.provider),
    ['anthropic', 'openai', 'google', 'ambient'],
  );
  assert.equal(all.at(-1)?.dollars, null);
  for (const e of all.slice(0, 3))
    assert.ok(e.dollars !== null && e.dollars > 0.01 && e.dollars < 2, e.model);
  assert.equal(traceLoad().requests, 30);
  // The round fits ten dollars including the fifth kept in each job.
  const [one, ...others] = estimate(tasksLoad());
  assert.deepEqual([one?.provider, others], ['anthropic', []]);
  assert.ok((one?.dollars ?? 9) > 0.01 && (one?.dollars ?? 9) < 10 * 0.8, String(one?.dollars));
  // Each answer may be looked at for a refusal, five of them for what they mean, and the judge of that is tried first.
  const looks = Object.keys(TASKS).length + 1 /* second K40 booking */ + 5 + MEANINGS.length;
  assert.equal(tasksLoad().cheap?.requests, looks);
  const complete = tasksLoad(true);
  assert.ok(complete.requests >= tasksLoad().requests);
  const [whole] = estimate(complete);
  assert.ok(
    whole?.dollars != null && whole.dollars > 0 && whole.dollars <= 10 * 0.8,
    'whole manifest plus reserve',
  );
  assert.deepEqual(Object.keys(LIVE).sort(), [
    'cache-share',
    'lookups',
    'memory',
    'models',
    'prefix',
    'skills',
    'skills-set',
    'style',
    'task-picks',
    'task-routes',
    'tasks',
    'told',
    'told-owner',
    'vault',
  ]);
  const vault = estimate((await LIVE['vault']?.()) ?? assert.fail());
  assert.ok(vault.reduce((n, e) => n + (e.dollars ?? 0), 0) < 5, 'inside the highest cap');
  // The kept set is priced per provider. The two together now exceed one job's $5 cap.
  const kept = estimate(await keptSetLoad()).filter(
    (e) => e.provider === 'anthropic' || e.provider === 'openai',
  );
  assert.equal(kept.length, 2);
  assert.ok((kept.find((e) => e.provider === 'anthropic')?.dollars ?? 0) > 1);
  const cap = 5;
  const runs = runsFor(cap, kept, false) ?? assert.fail(JSON.stringify(kept));
  const commands = planOf('skills-set', cap, kept).filter((line) => line.includes('gh workflow run'));
  assert.equal(commands.length, runs.length);
  for (const e of kept) {
    assert.ok(e.dollars !== null && e.dollars > 0 && e.dollars <= cap * 0.8, JSON.stringify(e));
    assert.equal(runs.filter((r) => r.only === 'all' || r.only === e.provider).length, 1);
    if (runs.length > 1) assert.ok(commands.some((line) => line.endsWith('-f only=' + e.provider)));
  }
  if (kept.reduce((sum, e) => sum + (e.dollars ?? 0), 0) > cap)
    assert.throws(() => sharesOf(cap, kept), /nothing was sent/);
  // The orders of L42e, and the cheap model that judges them.
  const [told] = estimate(toldLoad());
  assert.ok((told?.dollars ?? 9) > 0.5 && (told?.dollars ?? 9) < 5, String(told?.dollars));
  // The days of one owner end under the highest cap too, which they would not beside the orders of L42e.
  const [owner] = estimate(ownerLoad());
  assert.ok((owner?.dollars ?? 9) > 1 && (owner?.dollars ?? 9) < 5, String(owner?.dollars));
  for (const no of ['0', '6', '1.5', 'x', '']) assert.throws(() => capOf(no), no);
});
