import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { allowed } from '../../../daemon/test/support/no-network.ts';
import { PROVIDERS } from '../../live/models/providers.ts';
import { askProviders, chosen } from '../../live/skills/providers.ts';
import { runsFor, sharesOf } from '../../live/skills/share.ts';
import {
  type RouteRun,
  KEPT,
  addUp,
  partOf,
  readPart,
  readRun,
  runOf,
  setOf,
} from '../../live/tasks/route-parts.ts';
import { type RouteReport, notAsked, ownSentences, routed } from '../../live/tasks/route.ts';
import { type Estimate, LIVE, estimate, planOf, routesLoad } from '../../src/live.ts';

const own = ownSentences();
const priced = (dollars: Record<string, number | null>): Estimate[] =>
  Object.entries(dollars).map(([provider, d]) => ({ provider, model: 'm', dollars: d }));

test('live.parts: every sentence is in one part, and each part has something of every home', () => {
  for (const cut of [1, 2, 3, 7]) {
    const parts = Array.from({ length: cut }, (_, i) => partOf(own, `${i + 1}/${cut}`));
    assert.equal(parts.flat().length, own.length);
    assert.equal(new Set(parts.flat()).size, own.length);
  }
  const homes = (of: typeof own): string[] => [...new Set(of.map((s) => s.home))].sort();
  for (const part of ['1/2', '2/2']) assert.deepEqual(homes(partOf(own, part)), homes(own));
  for (const no of ['0/2', '3/2', '1', '1/0', '1/21', '1/2/3', '', 'a/b'])
    assert.throws(() => readPart(no), no);
});

test('live.parts: each planned run of task-routes ends under the cap of 5 dollars, and together they ask all', async () => {
  const load = await routesLoad();
  const costs = estimate(load);
  const known = costs.reduce((n, e) => n + (e.dollars ?? 0), 0);
  assert.ok(known > 5, 'one run would do, so nothing here is needed any more');
  for (const cap of [1, 2, 3, 4, 5]) {
    const runs = runsFor(cap, costs, true) ?? assert.fail();
    for (const r of runs) assert.ok((r.dollars ?? 9) <= cap * 0.8 + 1e-9, `${r.only} ${r.part} ${r.dollars}`);
    for (const { slug } of PROVIDERS) {
      const parts = runs.filter((r) => r.only === slug).map((r) => partOf(own, r.part).length);
      assert.equal(
        parts.reduce((n, p) => n + p, 0),
        own.length,
        slug,
      );
    }
  }
  // What the owner reads before a start: a price beside each command.
  const lines = planOf('task-routes', 5, costs);
  const starts = lines.filter((l) => l.includes('gh workflow run'));
  assert.equal(lines.length, starts.length * 2);
  for (const l of lines.filter((x) => !starts.includes(x))) assert.match(l, /: about \d\.\d\d dollars$/);
  assert.ok(
    starts.some((l) => l.endsWith('-f only=anthropic -f part=1/2')),
    starts.join('\n'),
  );
  // A suite that asks one provider alone, or all at once, is started as before.
  assert.equal(planOf('tasks', 2, estimate((await LIVE['tasks']?.()) ?? assert.fail())).length, 1);
});

test('live.parts: a suite that is not cut says so where no run of it can end', () => {
  const dear = priced({ anthropic: 3, openai: 1 });
  assert.equal(runsFor(2, dear, false), null);
  assert.deepEqual(planOf('skills', 2, dear), ['  No run of it can end under this cap.']);
  assert.deepEqual(runsFor(5, dear, false), [{ only: 'all', part: '1/1', dollars: 4 }]);
});

test('live.share: the dear provider gets the larger share, and a run that cannot end is not begun', () => {
  const shares = sharesOf(5, priced({ anthropic: 2, openai: 1, ambient: null }));
  // A price nobody knows here counts as the dearest.
  assert.deepEqual(
    [...shares],
    [
      ['anthropic', 2_000_000],
      ['openai', 1_000_000],
      ['ambient', 2_000_000],
    ],
  );
  assert.deepEqual([...sharesOf(2, priced({ ambient: null }))], [['ambient', 2_000_000]]);
  assert.throws(() => sharesOf(1, priced({ anthropic: 2.33 })), /2\.33 dollars are needed.*nothing was sent/);
});

function withEnv(t: TestContext, env: Record<string, string>): void {
  const before = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    for (const name of Object.keys(env)) {
      const was = before[name];
      if (was === undefined) delete process.env[name];
      else process.env[name] = was;
    }
  });
}
/** Runs a suite whose cost is far over the cap, or that has no key, and says what it wrote and whether it asked. */
async function refused(t: TestContext, env: Record<string, string>) {
  withEnv(t, { XINU_LIVE_CAP_DOLLARS: '1', XINU_LIVE_ONLY: 'anthropic', ...env });
  const said: string[] = [];
  t.mock.method(console, 'log', (line: string) => void said.push(line));
  let asked = 0;
  const ran = askProviders({
    load: { requests: 200, input: 900_000, cachedRead: 0, cacheWrite: 0, output: 60_000 },
    ask: () => Promise.resolve((asked += 1)),
    ...{ passed: () => true, table: () => '', none: () => 0 },
  });
  const error = await ran.then(
    () => assert.fail('it ran'),
    (e: unknown) => String(e),
  );
  return { error, said, asked };
}
test('live.cost_first: the cost is said before the first request, and over the cap there is none', async (t) => {
  const { error, said, asked } = await refused(t, { XINU_LIVE_ANTHROPIC_KEY: 'none' });
  assert.match(error, /nothing was sent/);
  assert.match(said.join('\n'), /^anthropic: 200 requests at most, about \d+\.\d\d dollars$/);
  assert.equal(asked, 0);
  assert.equal(process.env['XINU_LIVE_ANTHROPIC_KEY'], undefined, 'a key is read once');
});
test('live.reach: a provider can be reached while it is asked, and nobody else, and afterwards nobody', async (t) => {
  withEnv(t, {
    ...{ XINU_LIVE_CAP_DOLLARS: '5', XINU_LIVE_ONLY: 'all' },
    ...{ XINU_LIVE_ANTHROPIC_KEY: 'none', XINU_LIVE_OPENAI_KEY: 'none', XINU_LIVE_AMBIENT_KEY: 'none' },
  });
  t.mock.method(console, 'log', () => undefined);
  const seen = new Set<string>();
  // Nothing leaves: this stands in for the network, and refuses the key.
  t.mock.method(globalThis, 'fetch', (url: string | URL) => {
    seen.add(`${new URL(url).hostname} while open: ${[...allowed].join()}`);
    return Promise.resolve(new Response('{}', { status: 401 }));
  });
  const before = process.exitCode;
  await askProviders({
    load: { requests: 1, input: 1_000, cachedRead: 0, cacheWrite: 0, output: 100 },
    ask: () => Promise.resolve('asked'),
    ...{ passed: () => true, table: () => '', none: () => 'not asked' },
  });
  process.exitCode = before;
  const open = ['api.anthropic.com', 'api.openai.com', 'api.ambient.xyz'];
  assert.deepEqual(
    [...seen],
    open.map((h) => `${h} while open: ${h}`),
  );
  assert.equal(allowed.size, 0);
});
test('live.cost_first: of all providers only those with a key are counted, and the others are named', async (t) => {
  const { said } = await refused(t, { XINU_LIVE_ONLY: 'all', XINU_LIVE_OPENAI_KEY: 'none' });
  assert.equal(said.length, 2, said.join('\n'));
  assert.equal(said[0], 'NOT ASKED, for there is no key: anthropic, google, ambient');
  assert.match(said[1] ?? '', /^openai: 200 requests at most, about \d+\.\d\d dollars$/);
});
test('live.cost_first: a provider that is not chosen needs no key, and its key is not kept either', async (t) => {
  const { error, asked } = await refused(t, { XINU_LIVE_CAP_DOLLARS: '5', XINU_LIVE_OPENAI_KEY: 'none' });
  // About 6 dollars, or no key: which of the two is said first does not matter here.
  assert.match(error, /nothing was sent|has no key of anthropic/);
  assert.equal(asked, 0);
  assert.equal(process.env['XINU_LIVE_OPENAI_KEY'], undefined);
  assert.deepEqual(chosen('all'), PROVIDERS);
  assert.deepEqual(
    chosen('google').map((p) => p.slug),
    ['google'],
  );
  assert.throws(() => chosen('nobody'));
});

const SET = setOf(own);
const report = (provider: string, all: number, more: Partial<RouteReport> = {}): RouteReport => {
  const none = notAsked({ provider, model: `${provider}-1`, costMicro: 1e6, trouble: '' });
  delete none.trouble;
  return { ...none, asked: all, right: all, all, byCode: 5, ...more };
};
const run = (part: string, reports: RouteReport[], more: Partial<RouteRun> = {}): RouteRun => ({
  ...{ commit: 'c', set: SET, part, reports },
  ...more,
});
const others = PROVIDERS.slice(1).map((p) => run('1/1', [report(p.slug, 200)]));
const first = PROVIDERS[0]?.slug ?? assert.fail();
const sum = (runs: RouteRun[]): RouteReport => addUp([...runs, ...others])[0] ?? assert.fail();

test('live.add_up: the parts of a provider are one result, with one gate over all 200', () => {
  const runs = [run('1/2', [report(first, 100, { right: 91 })]), run('2/2', [report(first, 100)]), ...others];
  const all = addUp(runs);
  assert.equal(all.length, PROVIDERS.length);
  assert.ok(all.every(routed));
  const { asked, right, byCode, costMicro } = all[0] ?? assert.fail();
  assert.deepEqual([asked, right, byCode, costMicro], [200, 191, 10, 2_000_000]);
  // One part alone would have failed, and one sentence more fails the whole.
  assert.equal(routed(report(first, 100, { right: 91 })), false);
  assert.equal(
    routed(sum([run('1/2', [report(first, 100, { right: 89 })]), run('2/2', [report(first, 100)])])),
    false,
  );
});

test('live.add_up: what is missing, broke off or was asked in two ways is no pass', () => {
  const half = run('1/2', [report(first, 100)]);
  const broken = run('2/2', [report(first, 100, { asked: 40, trouble: 'cap' })]);
  assert.equal(sum([]).trouble, 'not asked yet');
  assert.equal(sum([half]).trouble, 'part 2/2 is missing');
  assert.equal(sum([half, broken]).trouble, 'part 2/2 is missing: cap');
  assert.equal(sum([half, run('2/3', [report(first, 67)])]).trouble, 'cut in more than one way');
  const model = run('2/2', [report(first, 100, { model: 'another' })]);
  assert.equal(sum([half, model]).trouble, 'asked more than one model');
  for (const runs of [[], [half], [half, broken], [half, model]]) assert.equal(routed(sum(runs)), false);
  assert.throws(() => addUp([half, run('2/2', [report(first, 100)], { commit: 'd' })]), /no one result/);
  assert.throws(() => addUp([half, run('2/2', [report(first, 100)], { set: 'other' })]), /no one result/);
});

test('live.add_up: a part that was started again counts with its worst try, and every try has its cost', () => {
  const bad = run('1/1', [report(first, 200, { right: 150, sureAndWrong: 1 })]);
  const good = run('1/1', [report(first, 200)]);
  const broken = run('1/1', [report(first, 200, { asked: 3, right: 3, trouble: 'cap' })]);
  const twice = sum([good, bad]);
  assert.deepEqual([twice.right, twice.sureAndWrong, twice.costMicro], [150, 1, 2_000_000]);
  assert.equal(routed(twice), false);
  const another = run('1/1', [report(first, 200, { model: 'another' })]);
  for (const runs of [
    [good, another],
    [another, good],
  ]) {
    assert.match(sum(runs).trouble ?? '', /asked more than one model/);
    assert.equal(routed(sum(runs)), false);
  }
  const again = sum([broken, good]);
  assert.deepEqual([again.right, again.costMicro, routed(again)], [200, 2_000_000, true]);
});

test('live.add_up: the file of a run has counts and no sentence, and the command adds the files up', (t) => {
  const made = runOf({ commit: 'c', set: SET, part: '1/1' }, [report(first, 200, { wrong: ['a sentence'] })]);
  const text = JSON.stringify(made);
  assert.ok(!text.includes('a sentence'));
  assert.deepEqual(readRun(text), JSON.parse(text));
  for (const no of [
    '{}',
    '[]',
    JSON.stringify({ ...made, part: '3/2' }),
    text.replace('"right":200', '"right":null'),
  ])
    assert.throws(() => readRun(no), no);

  const folder = mkdtempSync(join(tmpdir(), 'routes-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const put = (name: string, r: RouteRun): void => {
    mkdirSync(join(folder, name, 'routes'), { recursive: true });
    writeFileSync(join(folder, name, 'routes', KEPT), JSON.stringify(r));
  };
  const add = () =>
    spawnSync(process.execPath, [join(import.meta.dirname, '../../live/tasks/route.sum.ts'), folder], {
      encoding: 'utf8',
    });
  others.forEach((r, i) => put(`run-${i}`, r));
  const some = add();
  assert.equal(some.status, 1, some.stderr);
  assert.match(some.stdout, /not asked yet/);
  put('run-last', made);
  const whole = add();
  assert.equal(whole.status, 0, whole.stderr);
  assert.match(whole.stdout, new RegExp(`^${PROVIDERS.length} runs`));
});
