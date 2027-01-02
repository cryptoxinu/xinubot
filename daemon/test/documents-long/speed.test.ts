import assert from 'node:assert/strict';
import { cpus, loadavg } from 'node:os';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { documentsModule } from '../../src/documents/module.ts';
import type { Host } from '../../src/host.ts';
import type { SandboxRunner, Used } from '../../src/tools/shell/runner.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { oneSheet } from '../fixtures/workbooks/book.ts';
import { calls, pathIn, seen, sends, then, watch } from '../documents/support/talk.ts';

const ROWS = 100_000;
const CITIES = ['Rome', 'Bonn', 'Oslo', 'Turin', 'Ghent'];
const table = (): Buffer =>
  oneSheet([
    ['Date', 'City', 'Customer', 'Amount', 'Count', 'Note'],
    ...Array.from({ length: ROWS }, (_, i) => [
      { v: 45_000 + (i % 700), z: 'yyyy-mm-dd' },
      CITIES[i % CITIES.length] ?? '',
      `Customer ${i % 9_973}`,
      { v: ((i * 7_919) % 100_000) / 100, z: '#,##0.00 "€"' },
      i % 13,
      i % 3 === 0 ? 'paid' : null,
    ]),
  ]);

/**
 * Where the product runs the clock on the wall decides, as rule 11 says. On a computer that has more to do than it has
 * cores that clock tells how busy it is and nothing of the code, so there the time that the parser worked is judged.
 */
const isBusy = (): boolean => process.env['CI'] === undefined && (loadavg()[0] ?? 0) > cpus().length;

/**
 * GitHub's Macs are slow and shared, so there the work is judged and the clock is not asked. Seconds, in three rounds:
 * described 2.3, 2.3 and 2.4 of work (2.6, 1.9 and 3.3 on the clock): it has 3, as everywhere;
 * grouped 2.1, 2.0 and 2.0 (1.9, 2.2 and 2.2): it has 3, elsewhere 2;
 * grouped with nothing said of totals 2.6, 2.8 and 2.8 (2.1, 2.4 and 2.3), and earlier up to 3.1 (5.8): it has 5,
 * elsewhere 3.
 * The daemon has its 200 ms there too; it took 97 at most. These are limits of the test on GitHub's machine alone: what
 * ends a parser in the product is `PARSER_LIMITS`.
 */
const IS_GITHUBS = process.env['GITHUB_ACTIONS'] === 'true';
const JUDGED = IS_GITHUBS ? { isStrained: true } : {};

/** Rule 11 of L45: each reading is of a new process, and the owner talks to the bot meanwhile. */
async function measured(
  t: TestContext,
  args: JsonObject,
  mostMs: number,
  {
    file = ['orders.xlsx', table()],
    isStrained = isBusy(),
  }: { file?: [string, Buffer]; isStrained?: boolean } = {},
): Promise<void> {
  const [name, bytes] = file;
  const its: { host?: Host } = {};
  const real = async (): Promise<SandboxRunner> => {
    const host = its.host ?? assert.fail('not started');
    await host.need('core-shell');
    return host.port('sandbox');
  };
  const used: Used[] = [];
  // The sandbox of the daemon, which tells here what a job took.
  const telling: SandboxRunner = {
    available: async () => (await real()).available(),
    isAlive: (folder) => its.host?.port('sandbox').isAlive(folder) ?? false,
    leave: (folder) => its.host?.port('sandbox').leave(folder),
    serve: async (job, signal) => (await real()).serve(job, signal),
    run: async (job, signal) => {
      const result = await (await real()).run(job, signal);
      used.push(result.used);
      return result;
    },
  };
  const d = await wholeDaemon(
    t,
    [
      then((all) => calls('sheet', { ...args, source: { path: pathIn(all) } })),
      { events: [{ text: 'Read.' }, { stop: 'end' }] },
    ],
    { swap: (m, folder) => (m.name === 'documents' ? documentsModule({ folder, sandbox: telling }) : m) },
  );
  its.host = d.host;
  watch(d.script);
  const run = await sends(d.phone, await d.thread(), 'What is in it?', name, bytes);
  const other = await d.thread();
  let [slowest, asked, isOver] = [0, 0, false];
  const end = d.settled(run).finally(() => (isOver = true));
  while (!isOver) {
    const from = performance.now();
    await d.phone.call('GET', '/health');
    slowest = Math.max(slowest, performance.now() - from);
    if (asked++ % 5 === 0) await d.phone.change('POST', `/threads/${other}/reset`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(await end, 'succeeded', d.lines.slice(-8).join(''));
  const [step] = d.rows("SELECT started_at, ended_at FROM steps WHERE kind = 'tool' AND tool = 'sheet'");
  const ms = Number(step?.['ended_at']) - Number(step?.['started_at']);
  const [{ memoryBytes = 0, cpuMs = 0 } = {}] = used;
  const answer = /"tool_result".*$/m.exec(seen())?.[0].length ?? 0;
  const figures = {
    ...{ op: args['op'], judgedBy: isStrained ? 'work' : 'clock', load: Math.round(loadavg()[0] ?? 0) },
    ms,
    cpuMs,
    peakMb: Math.round(memoryBytes / 1024 ** 2),
    health: Math.round(slowest),
    asked,
    tokens: Math.round(answer / 3.5),
  };
  t.diagnostic(JSON.stringify(figures));
  // By its name, so that a slow growth can be read from run to run.
  t.diagnostic(`work: ${Math.round(cpuMs)} of ${mostMs} ms: ${t.name}`);
  assert.doesNotMatch(seen(), /"is_error":true/);
  assert.ok(memoryBytes > 0 && memoryBytes < 512 * 1024 ** 2, 'the memory of the parser');
  assert.ok(cpuMs > 0 && cpuMs <= mostMs, `it took ${cpuMs} ms of work`);
  if (!isBusy()) assert.ok(slowest <= 200, `the daemon answered after ${slowest} ms`);
  if (!isStrained) assert.ok(ms <= mostMs, `it took ${ms} ms`);
}

test(
  'speed: a table of 100,000 rows is described within 3 seconds, and the daemon answers meanwhile',
  ON_MAC,
  (t) => measured(t, { op: 'describe' }, 3000, JUDGED),
);
const grouped = (totals?: 'keep'): JsonObject => ({
  op: 'query',
  query: {
    table: `Data!A1:F${ROWS + 1}`,
    ...(totals === undefined ? {} : { totals }),
    groupBy: ['City', 'Date.year'],
    measures: [
      { fn: 'sum', column: 'Amount', as: 'sum' },
      { fn: 'avg', column: 'Amount', as: 'mean' },
    ],
  },
});
test(
  'speed: a grouped question about it is answered within 2 seconds, and the daemon answers meanwhile',
  ON_MAC,
  (t) => measured(t, grouped('keep'), IS_GITHUBS ? 3000 : 2000, JUDGED),
);
test(
  'speed: one that says nothing of totals has every row looked at as one, and is answered in time',
  ON_MAC,
  (t) => measured(t, grouped(), IS_GITHUBS ? 5000 : 3000, JUDGED),
);

test(
  'question K18: the mean order by country, top five, of 400,000 rows is right, and the parser stays below its limits',
  ON_MAC,
  async (t) => {
    const countries = Array.from({ length: 12 }, (_, i) => `Country ${i}`);
    const all = countries.map(() => ({ cents: 0, count: 0 }));
    const lines = ['Order,Country,Amount'];
    for (let i = 0; i < 400_000; i++) {
      const at = (i * 7) % 12;
      const cents = 1000 + ((i * 7_919) % 90_000) + at * 100;
      const of = all[at] ?? assert.fail();
      of.cents += cents;
      of.count++;
      lines.push(`${i},Country ${at},${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`);
    }
    const best = all
      .map(({ cents, count }, i) => ({ country: `Country ${i}`, mean: cents / count / 100 }))
      .sort((a, b) => b.mean - a.mean)
      .slice(0, 5);
    const query = {
      ...{ table: 'Sheet1!A1:C400001', totals: 'keep', groupBy: ['Country'], limit: 5 },
      measures: [{ fn: 'avg', column: 'Amount', as: 'mean' }],
      sort: [{ field: 'mean', dir: 'desc' }],
    };
    await measured(t, { op: 'query', query }, 30_000, {
      file: ['orders.csv', Buffer.from(lines.join('\n'))],
    });
    const [, rows = assert.fail()] = /"rows":(\[\[.*?\]\])/.exec(seen()) ?? [];
    const got = JSON.parse(rows) as [string, { n: string }][];
    assert.deepEqual(
      got.map(([country, mean]) => [country, Number(mean.n).toFixed(6)]),
      best.map((b) => [b.country, b.mean.toFixed(6)]),
    );
  },
);
