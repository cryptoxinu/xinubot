import assert from 'node:assert/strict';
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

/** Rule 11 of L45, on the build machine: each reading is of a new process, and the owner talks to the bot meanwhile. */
async function measured(t: TestContext, args: JsonObject, mostMs: number): Promise<void> {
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
  const run = await sends(d.phone, await d.thread(), 'What is in it?', 'orders.xlsx', table());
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
    op: args['op'],
    ms,
    cpuMs,
    peakMb: Math.round(memoryBytes / 1024 ** 2),
    health: Math.round(slowest),
    asked,
    tokens: Math.round(answer / 3.5),
  };
  t.diagnostic(JSON.stringify(figures));
  assert.doesNotMatch(seen(), /"is_error":true/);
  assert.ok(memoryBytes > 0 && memoryBytes < 512 * 1024 ** 2, 'the memory of the parser');
  assert.ok(ms <= mostMs, `it took ${ms} ms`);
  assert.ok(slowest <= 200, `the daemon answered after ${slowest} ms`);
}

test(
  'speed: a table of 100,000 rows is described within 3 seconds, and the daemon answers meanwhile',
  ON_MAC,
  (t) => measured(t, { op: 'describe' }, 3000),
);
test(
  'speed: a grouped question about it is answered within 2 seconds, and the daemon answers meanwhile',
  ON_MAC,
  (t) =>
    measured(
      t,
      {
        op: 'query',
        query: {
          table: `Data!A1:F${ROWS + 1}`,
          totals: 'keep',
          groupBy: ['City', 'Date.year'],
          measures: [
            { fn: 'sum', column: 'Amount', as: 'sum' },
            { fn: 'avg', column: 'Amount', as: 'mean' },
          ],
        },
      },
      2000,
    ),
);
