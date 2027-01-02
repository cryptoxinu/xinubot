import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ApprovalCard } from '@xinu/proto';
import type { OnDisowned } from '../../src/gateway/ports.ts';
import type { DaemonModule, Host } from '../../src/host.ts';
import { systemsModule } from '../../src/systems/module.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { turnOn } from '../support/choice.ts';
import { says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { onPlain, plainRunner } from '../support/plain-runner.ts';
import { beginNow } from '../support/triggers-now.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { DAY, answers, counter, logOf, reads, refused, system, systemDay, tries } from './day.ts';
import { COUNTS, PRICES, type Sample, byHand, cron, pricesOf, pull } from './samples.ts';

const json = (body: string) => ({ type: 'application/json', body });
const PAGE = pricesOf('2026-12-01', { Rye: 120 });
const sites = {
  sites: (web: { set(path: string, b: unknown): void }, now: () => number): void => {
    const page = () => json(pricesOf(new Date(now()).toISOString().slice(0, 10), { Rye: 120, Oats: 130 }));
    web.set('example.com/prices.json', page);
    web.set('example.org/prices.json', page);
  },
};
const withFile = (s: Sample, path: string, text: string | null): Sample => {
  const others = Object.fromEntries(Object.entries(s.files).filter(([k]) => k !== path));
  return { ...s, files: text === null ? others : { ...others, [path]: text } };
};
test('system.propose, tells.tested: a draft that does not show what it says is not kept', async (t) => {
  const s = pull();
  const read = s.files['tests/pull.report.json'] ?? '';
  const failing = (s.files['tests/rules.test.mjs'] ?? '').replace('price: 99 }]))', 'price: 1 }]))');
  const drafts: [Sample, RegExp][] = [
    [withFile(s, 'tests/rules.test.mjs', failing), /ended with an error/],
    [withFile(s, 'tests/rules.test.mjs', null), /a system has tests/],
    [withFile(s, 'tests/pull.nothing.json', null), /tests\/pull\.nothing\.json holds an input/],
    [withFile(s, 'tests/pull.nothing.json', read), /gave \\*"report\\*" and not \\*"nothing/],
    [
      { ...s, manifest: { ...s.manifest, inputs: ['https://example.net/other.json'] } },
      /with web_fetch first/,
    ],
    [{ ...s, manifest: { ...s.manifest, space: 'work' } }, /only work in the space personal/],
    [{ ...s, manifest: { ...s.manifest, runtime: { language: 'python' } } }, /not built yet/],
    [withFile(s, 'src/pull.mjs', "import { request } from 'node:https';"), /cannot use node:https/],
  ];
  // A run rests after five calls in a row that failed, so there are three of them, and each reads the page.
  const calls: [Turn, RegExp][] = [
    ...drafts.map(([draft, what]): [Turn, RegExp] => [tries(draft), what]),
    [system('propose', { slug: 'morning-prices' }), /there is no such draft/],
    [tries(s, { step: 'pull' }), /tried, and not kept/],
  ];
  const parts = [calls.slice(0, 4), calls.slice(4, 8), calls.slice(8)];
  const y = await systemDay(
    t,
    parts.flatMap((part) => [reads(PRICES), ...part.map(([turn]) => turn), says('It does not work yet.')]),
    sites,
  );
  const thread = await y.d.thread();
  for (const [n, part] of parts.entries()) {
    const from = y.d.script.seen.length;
    assert.equal(await y.d.ask(thread, `Watch ${PRICES}`), 'succeeded', logOf(y.d));
    const back = answers(y, from + 2);
    part.forEach(([, what], i) => assert.match(back[i] ?? '', what, `part ${n}, call ${i}`));
  }
  assert.deepEqual(y.d.rows('SELECT 1 FROM system_versions'), []);
  assert.deepEqual([y.notices('system_keep'), y.cards()], [[], []]);
  y.d.script.check();
});

/** A page that the bot found itself: the owner never named it. */
const own = 'https://example.org/prices.json';
const moved = (files = pull().files, urls = [own]): Sample => ({
  manifest: { ...pull().manifest, inputs: urls },
  files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.replaceAll(PRICES, own)])),
});

test('system.authority, system.covered: one sheet for the addresses, and a later version asks only for another one', async (t) => {
  const s = pull();
  const later = moved({ ...s.files, 'src/rules.mjs': `${s.files['src/rules.mjs'] ?? ''}// a word\n` });
  const more = 'https://example.net/prices.json';
  const both = withFile(
    withFile(
      moved(s.files, [own, more]),
      'tests/pull.report.json',
      JSON.stringify({
        now: Date.UTC(2026, 0, 1),
        pages: { [own]: pricesOf('2026-01-01', { Rye: 9 }), [more]: PAGE },
      }),
    ),
    'tests/pull.nothing.json',
    JSON.stringify({
      now: Date.UTC(2026, 0, 1),
      pages: { [own]: pricesOf('2026-01-01', { Rye: 900 }), [more]: PAGE },
    }),
  );
  const propose = system('propose', { slug: 'morning-prices' });
  const y = await systemDay(
    t,
    [
      ...[reads(own), tries(moved()), propose, says('It runs.')],
      ...[tries(later), propose, says('It is better now.')],
      ...[reads(more), tries(both), propose, says('It reads both.')],
      ...[system('rollback', { slug: 'morning-prices' }), says('It is back.')],
    ],
    { sites: (web, now) => (sites.sites(web, now), web.set('example.net/prices.json', json(PAGE))) },
  );
  const { d } = y;
  const thread = await d.thread();
  const card = (): ApprovalCard =>
    JSON.parse(
      String(
        d.rows("SELECT body FROM cards WHERE kind = 'approval' ORDER BY rowid DESC LIMIT 1")[0]?.['body'],
      ),
    ) as ApprovalCard;
  assert.equal(await d.ask(thread, 'Find me a source for prices and watch it.'), 'needs_owner', y.back());
  assert.deepEqual(y.notices('system_keep'), [], 'a tap cannot stand for the signature');
  assert.match(JSON.stringify(card()), /example\.org\/prices\.json/);
  assert.match(JSON.stringify(card()), /It asks no model/);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', logOf(d));
  assert.equal(y.stored('morning-prices')?.['version'], 1);

  assert.equal(await d.ask(thread, 'Make it better.'), 'succeeded', y.back());
  assert.deepEqual(
    [y.stored('morning-prices')?.['version'], y.asked()],
    [2, 1],
    `the same address is on the sheet: ${answers(y).slice(-4).join('\n')}`,
  );

  assert.equal(await d.ask(thread, `Read ${more} too.`), 'needs_owner', y.back());
  assert.match(JSON.stringify(card()), /example\.net\/prices\.json/);
  assert.equal(y.stored('morning-prices')?.['version'], 2, 'what runs goes on as it was');
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', logOf(d));
  assert.equal(y.stored('morning-prices')?.['version'], 3);

  assert.equal(await d.ask(thread, 'Take that back.'), 'succeeded', y.back());
  assert.deepEqual([y.stored('morning-prices')?.['version'], y.asked()], [2, 2]);
  const there = JSON.parse(
    readFileSync(join(d.root, 'home/bots/primary/systems/morning-prices/system.json'), 'utf8'),
  ) as { inputs: string[] };
  assert.deepEqual(there.inputs, [own], 'its files are those of the version before');
  d.script.check();
});

test('system.full_access: also then the owner signs for a page that they never named', async (t) => {
  const y = await systemDay(
    t,
    [reads(own), tries(moved()), system('propose', { slug: 'morning-prices' }), says('It runs.')],
    sites,
  );
  const { d } = y;
  await turnOn(d);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Find me a source for prices and watch it.'), 'needs_owner', y.back());
  assert.deepEqual([y.asked(), y.stored('morning-prices')], [1, undefined], 'one question, and nothing runs');
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', logOf(d));
  assert.equal(y.stored('morning-prices')?.['state'], 'on');
  d.script.check();
});

test('step.manual, remove.undo: kept with one tap, started once for each tap, paused, removed and brought back', async (t) => {
  const y = await counter(t, [
    system('run_step', { slug: 'counter', step: 'count' }),
    system('logs', { slug: 'counter' }),
    system('status', { slug: 'counter' }),
    system('checkout', { slug: 'counter' }),
    system('list'),
    system('guide'),
    system('remove', { slug: 'counter' }),
    says('It is gone.'),
  ]);
  const { d } = y;
  const op = { clientOpId: 'the-same-tap-of-the-owner' };
  assert.equal(await y.start('counter', 'count', op), 'created');
  await y.start('counter', 'count', op);
  await y.kept(1);
  await y.start('counter', 'count');
  await y.kept(2);
  assert.deepEqual(
    y.cards().map((c) => /Started (\d+) times/.exec(c)?.[1]),
    ['1', '1', '2'],
    'the first was the trial',
  );
  assert.match(await refused(y.start('counter', 'none')), /not_found|404/);

  const { system: view, runs } = await y.one('counter');
  assert.deepEqual([view.state, view.health, view.why, view.steps[0]?.byHand], ['on', 'ok', 'free', true]);
  assert.deepEqual(
    runs.map((r) => r.result),
    ['report', 'report'],
  );
  const all = (await d.phone.call('GET', '/systems'))['systems'] as unknown as { slug: string }[];
  assert.deepEqual(
    all.map((s) => s.slug),
    ['counter'],
  );

  assert.equal((await y.state('counter', 'pause')).state, 'paused');
  assert.match(await refused(y.start('counter', 'count')), /it is paused/);
  assert.equal((await y.state('counter', 'resume')).health, 'ok');
  assert.equal((await y.state('counter', 'stop')).state, 'stopped');
  assert.equal((await y.state('counter', 'resume')).state, 'on');
  assert.match(await refused(y.state('counter', 'rollback')), /not there any more/);

  assert.equal(
    await d.ask(y.thread, 'Count once more, show me everything and throw it away.'),
    'succeeded',
    logOf(d),
  );
  const back = answers(y, 3);
  assert.match(back[0] ?? '', /started|at work/);
  assert.match(back[2] ?? '', /health\W+ok\W/);
  assert.match(back[3] ?? '', /src\/count\.mjs/);
  assert.match(back[5] ?? '', /A system is a small folder/);
  assert.match(back[6] ?? '', /status\W+removed\W/);
  await until(
    'the last one is over',
    () => d.rows("SELECT 1 FROM occurrences WHERE state IN ('due', 'running')").length === 0,
  );
  const folder = join(d.root, 'home/bots/primary/systems/counter');
  assert.equal(existsSync(join(folder, 'system.json')), false);
  assert.deepEqual(d.rows("SELECT 1 FROM automations WHERE slug GLOB 'sys-*'"), []);
  const [gone] = y.notices('system_made');
  assert.match(gone?.text ?? '', /“Counter” was removed\./);

  const n = y.runs().length;
  await d.phone.answer(gone?.id ?? '', { action: 'undo' });
  assert.ok(existsSync(join(folder, 'src/count.mjs')));
  await y.start('counter', 'count');
  await y.kept(n + 1);
  const rows = JSON.parse(String(y.runs().at(-1)?.['rows'])) as { values: { n: number } }[];
  assert.ok((rows[0]?.values.n ?? 0) >= 3, 'it goes on from what it had kept');

  // Nobody brings back what was removed longer ago than 30 days.
  await y.state('counter', 'remove');
  await d.waited(31 * DAY);
  await d.waited(DAY);
  await until('the upkeep', () => y.stored('counter') === undefined, 60_000);
  assert.deepEqual(
    ['system_versions', 'system_runs'].flatMap((x) => d.rows(`SELECT 1 FROM ${x}`)),
    [],
  );
});

test('system.start_checks: files that were changed on the disk do not run, and the owner is told once', async (t) => {
  const y = await counter(t);
  const file = join(y.d.root, 'home/bots/primary/systems/counter/src/count.mjs');
  const was = readFileSync(file, 'utf8');
  writeFileSync(file, was.replace('Started', 'Stolen'));
  await y.start('counter', 'count');
  await until('it stands still', () => y.stored('counter')?.['state'] === 'held', 60_000);
  assert.deepEqual([y.stored('counter')?.['reason'], y.notices('system_changed').length], ['changed', 1]);
  assert.ok(!y.cards().join().includes('Stolen'));
  assert.match(await refused(y.start('counter', 'count')), /it is held/);
  const { system: view } = await y.one('counter');
  assert.deepEqual(
    [view.health, view.healthWords],
    ['held', 'Its files were changed after they were checked. Let it go on, or ask your bot to look at it.'],
  );
  writeFileSync(file, was);
  await y.state('counter', 'resume');
  const n = y.runs().length;
  await y.start('counter', 'count');
  await y.kept(n + 1);
  assert.equal(y.runs().at(-1)?.['result'], 'report');
});

test('health.states: what a step cannot do is failed with its reason, and three in a row say so', async (t) => {
  // It runs in the trial, and later its result differs each time that it is done.
  const y = await counter(
    t,
    [],
    byHand(`if (input.state === null) gives({ result: 'report', text: 'fine', state: { n: 1 } });
else gives({ result: 'report', text: import.meta.dirname });`),
  );
  await y.start('counter', 'count');
  await y.kept(1);
  for (let i = 0; i < 3; i++) {
    await y.start('counter', 'count');
    await y.kept(i + 2);
  }
  assert.deepEqual(
    y.runs().map((r) => r['reason']),
    [null, ...Array.from({ length: 3 }, () => 'not_repeatable')],
  );
  const { system: view } = await y.one('counter');
  assert.equal(view.health, 'failing');
  assert.match(view.steps[0]?.line ?? '', /^Failed .*two results for the same data/);
  assert.equal(y.cards().length, 2, 'the trial and the first one');
});

test('step.no_sandbox: a step that finds the sandbox off has not failed, and runs once it is there', async (t) => {
  let isOff = false;
  const shut = { ...plainRunner, available: () => Promise.resolve(!isOff) };
  const y = await counter(t, [], byHand(COUNTS), {
    swapSystems: (root: string) => onPlain((sandbox) => systemsModule({ dir: { root }, sandbox }), shut),
  });
  const { d } = y;
  isOff = true;
  await y.start('counter', 'count');
  const waits =
    "SELECT 1 FROM occurrences WHERE state = 'due' AND started_at IS NULL AND unknown_since IS NOT NULL";
  await until('it waits', () => d.rows(waits).length === 1);
  assert.deepEqual(y.runs(), [], 'nothing of it has run, so nothing has failed');
  assert.equal((await y.one('counter')).system.health, 'ok');
  isOff = false;
  await d.waited(60_000);
  await y.kept(1);
  assert.deepEqual(
    y.runs().map((r) => r['result']),
    ['report'],
  );
  assert.match(y.cards().at(-1) ?? '', /Started 1 times/);
});

test('step.commit: killed before or after its end is written, a run counts once with all that it kept', async (t) => {
  for (const point of ['before_occ_answer', 'after_occ_answer'])
    await t.test(point, async (t) => {
      const book = {
        ...{ currency: 'USD', startCash: 1000, costBps: 10, perOrder: 500, perDay: 500, loss: 500 },
        instruments: ['AAA'],
      };
      const s = byHand(
        `const n = (input.state?.n ?? 0) + 1;
gives({
  result: 'report', text: 'Run ' + n, state: { n },
  marks: [{ instrument: 'AAA', price: 100 + n, at: input.now - 1 }],
  orders: [{ id: 'o' + n, instrument: 'AAA', side: 'buy', quantity: '1', limit: 200, currency: 'USD' }],
});`,
        { book },
      );
      const y = await counter(t, [], s);
      const { d } = y;
      const cards = y.cards().length;
      d.phone.drop();
      const child = join(import.meta.dirname, 'child.ts');
      const first = await d.asProcess({ XINU_FAULT: `${point}:1` }, child);
      let end: unknown = null;
      void first.ended.then((e) => (end = e));
      t.diagnostic('the first one works');
      await beginNow(d.phone);
      t.diagnostic(`tapped: ${await refused(y.start('counter', 'count'))}`);
      // A point that this work never passes would else be waited for without an end.
      await until('the first one is killed', () => end !== null, 90_000).catch((e: unknown) => {
        throw new Error(first.lines().slice(-20).join('\n'), { cause: e });
      });
      assert.deepEqual(end, { code: null, signal: 'SIGKILL' });
      t.diagnostic('it was killed');
      const second = await d.asProcess({}, child);
      await beginNow(d.phone);
      t.diagnostic('the second one works');
      const late = performance.now() + 90_000;
      while ((await y.one('counter')).runs.filter((r) => r.result === 'report').length === 0) {
        if (performance.now() > late) assert.fail(second.lines().slice(-30).join('\n'));
        await d.phone.sync();
      }
      t.diagnostic('the run is there');
      second.child.kill('SIGTERM');
      assert.equal((await second.ended).code, 0);
      const one = (sql: string): number => d.rows(sql).length;
      assert.deepEqual(
        [
          one('SELECT 1 FROM system_runs'),
          one('SELECT 1 FROM system_orders'),
          one('SELECT 1 FROM system_marks'),
        ],
        [1, 1, 1],
      );
      assert.equal(y.cards().length, cards + 1);
      const [state] = d.rows(
        "SELECT position FROM cursors WHERE account_id = 'aut:primary/sys-counter-count' AND stream = 'state'",
      );
      assert.match(String(state?.['position']), /"n":1/);
    });
});

test('purge.derived: with the talk that it was made of, a system, what it kept and its files are gone', async (t) => {
  const y = await counter(t, [], byHand(COUNTS, {}, { trigger: cron(7) }));
  const { d } = y;
  await y.morning(1);
  const purger = d.host.port('purger');
  const refs = [`title:${y.thread}`, ...d.rows('SELECT id FROM messages').map((m) => String(m['id']))];
  const all = await purger.gather(refs);
  assert.ok(all !== null);
  d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  await until('it has ended', () => y.stored('counter') === undefined, 60_000);
  for (const table of ['system_versions', 'system_runs', 'system_orders', 'system_marks'])
    assert.deepEqual(d.rows(`SELECT 1 FROM ${table}`), [], table);
  await until(
    'its automation is gone',
    () => d.rows("SELECT 1 FROM automations WHERE slug GLOB 'sys-*'").length === 0,
  );
  await until(
    'the history is clean',
    () => d.rows("SELECT 1 FROM meta WHERE key = 'systems_history'").length === 0,
  );
  assert.equal(existsSync(join(d.root, 'home/bots/primary/systems/counter/system.json')), false);
  const kept: string[] = [];
  for await (const v of d.host.port('homeRepo').versions()) kept.push(`${v.path}\n${v.text}`);
  assert.ok(kept.length > 0);
  const ours = kept.filter((x) => /^\S*counter/.test(x) || x.includes("text: 'Started '"));
  assert.deepEqual(ours, [], 'nor does any version of its files stay');
  assert.deepEqual(d.rows("SELECT 1 FROM home_paths WHERE path GLOB '*counter*'"), []);
  assert.deepEqual(d.rows("SELECT 1 FROM cursors WHERE account_id GLOB '*counter*'"), []);
});

/** The module as it is, and what it does when a device is taken back is kept for the test. */
function listening() {
  let heard: OnDisowned | null = null;
  const swapSystems = (root: string): DaemonModule => {
    const m = onPlain((sandbox) => systemsModule({ dir: { root }, sandbox }));
    return {
      ...m,
      wire(h: Host) {
        const extend: Host['extend'] = (port, fn) => {
          if (port === 'devices')
            (fn as (d: { onDisowned(f: OnDisowned): void }) => void)({ onDisowned: (f) => (heard = f) });
          h.extend(port, fn);
        };
        m.wire(
          new Proxy(h, {
            get(of, key) {
              if (key === 'extend') return extend;
              const v: unknown = Reflect.get(of, key, of);
              return typeof v === 'function' ? (v.bind(of) as unknown) : v;
            },
          }),
        );
      },
    };
  };
  const takesBack = (d: WholeDaemon, runs: string[], devices: string[] = []): string =>
    d.store.tx((tx) => (heard ?? assert.fail())(tx, { devices, runs, by: d.phone.id, deeds: [] })).join();
  return { swapSystems, takesBack };
}

test('system.disowned: what a device that was never the owner’s had made stands still, and is named', async (t) => {
  const { swapSystems, takesBack } = listening();
  const y = await counter(t, [], byHand(COUNTS), { swapSystems });
  const { d } = y;
  const run = String(d.rows('SELECT run_id FROM system_versions')[0]?.['run_id']);
  assert.equal(takesBack(d, ['run_other']), '');
  assert.match(takesBack(d, [run]), /“Counter” of primary/);
  const { system: view } = await y.one('counter');
  assert.deepEqual([view.state, view.health], ['held', 'held']);
  assert.match(await refused(y.start('counter', 'count')), /it is held/);
  assert.equal((await y.state('counter', 'resume')).state, 'on', 'they want it all the same');
  assert.equal(
    takesBack(d, [], [d.phone.id]),
    'These systems stand still, for it had a part in them: “Counter” of primary.',
  );
});

test('system.disowned: no way back leads to its versions, neither an older one nor one that was removed', async (t) => {
  const { swapSystems, takesBack } = listening();
  const later = byHand(`${COUNTS} // better`);
  const y = await counter(
    t,
    [
      tries(later),
      system('propose', { slug: 'counter' }),
      says('It is better.'),
      system('rollback', { slug: 'counter' }),
      says('It cannot go back.'),
    ],
    byHand(COUNTS),
    { swapSystems },
  );
  const { d } = y;
  const [first] = d.rows('SELECT run_id, digest FROM system_versions');
  assert.equal(await d.ask(y.thread, 'Make it better.'), 'succeeded', logOf(d));
  const digest = y.stored('counter')?.['digest'];
  assert.notEqual(digest, first?.['digest']);
  // The first version was asked for by the device, and the one in force was not.
  assert.equal(takesBack(d, [String(first?.['run_id'])]), '');
  assert.equal(y.stored('counter')?.['state'], 'on');
  assert.equal(await d.ask(y.thread, 'Go back.'), 'succeeded', logOf(d));
  assert.match(y.back(), /never the owner’s had a part in that version/);
  const stranger = /had a part in that version/;
  assert.match(await refused(y.state('counter', 'rollback')), stranger);
  assert.equal(y.stored('counter')?.['digest'], digest);
  const evenSo = async (state: string): Promise<unknown> =>
    (await d.phone.change('POST', '/systems/primary/counter/state', { state, evenSo: true }))['system'];
  await evenSo('rollback');
  assert.equal(y.stored('counter')?.['digest'], first?.['digest'], 'the owner has read it and wants it');

  await y.state('counter', 'remove');
  assert.equal(takesBack(d, [String(first?.['run_id'])]), '');
  assert.match(await refused(y.state('counter', 'restore')), stranger);
  assert.equal(y.stored('counter')?.['state'], 'removed');
  await evenSo('restore');
  assert.equal(y.stored('counter')?.['state'], 'on');
});

test('system.disowned: what it only signed stands still too, and its sheet covers no later version', async (t) => {
  const { swapSystems, takesBack } = listening();
  const propose = system('propose', { slug: 'morning-prices' });
  const y = await systemDay(t, [reads(own), tries(moved()), propose, says('It runs.')], {
    ...sites,
    swapSystems,
  });
  const { d } = y;
  assert.equal(await d.ask(await d.thread(), 'Find me a source and watch it.'), 'needs_owner', y.back());
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', logOf(d));
  // By the key alone: the run was one of the owner's, and no device had tapped.
  assert.deepEqual(
    d.rows('SELECT device_id FROM system_versions').map((x) => x['device_id']),
    [null],
  );
  assert.match(takesBack(d, [], [d.phone.id]), /“Morning prices” of primary/);
  assert.deepEqual(
    [y.stored('morning-prices')?.['state'], y.stored('morning-prices')?.['reason']],
    ['held', 'device'],
  );
  assert.deepEqual(JSON.parse(String(y.stored('morning-prices')?.['authority'])), {
    by: 'signed',
    inputs: [],
  });
});

for (const isPrivate of [false, true])
  test(`system.disowned: ${isPrivate ? 'one of a private talk that was put away' : 'it'} stands still also in a start without the scheduler`, async (t) => {
    const { d, thread } = await counter(t, [], byHand(COUNTS), { isPrivate });
    const run = String(d.rows('SELECT run_id FROM system_versions')[0]?.['run_id']);
    if (isPrivate)
      d.store.tx((tx) => tx.prepare('UPDATE threads SET archived_at = 1 WHERE id = ?').run([thread]));
    await d.stop();
    const { swapSystems, takesBack } = listening();
    const next = await wholeDaemon(t, [], {
      again: {
        ...{ root: d.root, secrets: Object.fromEntries(d.mac.secrets) },
        mac: { memory: d.mac.memory, vault: d.mac.vault },
      },
      missing: 'scheduler',
      swap: (m, root) => (m.name === 'systems' ? swapSystems(root) : m),
    });
    assert.equal(await next.host.need('systems'), 'ready');
    // The list that everybody may read does not name one of a private talk.
    assert.match(takesBack(next, [run]), isPrivate ? /^$/ : /“Counter” of primary/);
    assert.equal(next.rows('SELECT state FROM systems')[0]?.['state'], 'held');
  });
