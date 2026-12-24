import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { HouseView } from '@xinu/proto';
import { simulatedHouse } from '../../../fakes/house/index.ts';
import { buildBundles } from '../../../tools/src/build.ts';
import { systemClock } from '../../src/clock.ts';
import { PLACE } from '../../src/house/simulated-host.ts';
import { usageOf } from '../house/support/usage.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { until } from '../support/model-lab.ts';
import { ScriptedClients } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';

const MINUTES = Number(process.env['XINU_REST_MINUTES'] ?? 10);
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const sizeOf = (file: string): number => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
/** The process that the daemon started for the house. */
const programOf = (daemon: number): number => {
  const all = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8' }).split('\n');
  const its = all.map((l) => l.trim().split(/\s+/)).filter(([, parent]) => Number(parent) === daemon);
  const found = its.find((words) => words.some((w) => /xinu-house\.mjs$/.test(w)));
  assert.ok(found !== undefined, 'the program of the house was not found');
  return Number(found[0]);
};

test('house-long.rest: with 40 devices at rest neither memory nor store nor log grows from minute to minute', async (t) => {
  const home = await simulatedHouse();
  let end = (): Promise<unknown> => Promise.resolve();
  // The devices go last: a program that still speaks to one of them is ended before.
  t.after(async () => {
    await end();
    await home.close();
  });
  const out = tempRoot(t);
  await buildBundles({ kind: 'development', outDir: out });
  const data = join(tempRoot(t), 'data');
  mkdirSync(join(data, 'house'), { recursive: true, mode: 0o700 });
  writeFileSync(join(data, 'house', PLACE), JSON.stringify({ hub: home.hub.port }));
  const d = await startDaemon(t, { data, main: join(out, 'xinud.mjs') });
  end = () => (d.child.kill('SIGTERM'), d.ended);
  await until('the daemon works', () => d.lines().some((l) => l.includes('"step":"work"')));
  const phone = new ScriptedClients(t, { port: d.port, clock: systemClock }).device('phone');
  await phone.pair((await d.helper.call('daemon.pairing_begin', {})).qr);
  const look = async (): Promise<HouseView> => (await phone.call('GET', '/house')) as unknown as HouseView;
  while ((await look()).place !== 'here') await pause(100);

  const lamps = await Promise.all(Array.from({ length: 28 }, (_, i) => home.lamp(`Lamp ${i}`)));
  for (const x of [...lamps, await home.bridge('Bridge', 12)]) {
    const said = await phone.change('POST', '/house/pair', { proof: { code: x.square } });
    assert.equal(said['state'], 'added', JSON.stringify(said));
  }
  assert.equal((await look()).parts.length, 40);

  // From here nobody asks and nothing changes: the phone looks at another page.
  const [xinud, house] = [d.child.pid ?? 0, programOf(d.child.pid ?? 0)];
  // Another part of the daemon may end its work within these minutes, and says so once.
  const said = (): string[] => d.lines().filter((l) => !l.includes('"event":"module.off"'));
  const measure = () => ({
    ...{ at: performance.now(), when: Date.now(), house: usageOf(house), xinud: usageOf(xinud) },
    store: ['', '-wal'].reduce((sum, end) => sum + sizeOf(join(data, `xinu.db${end}`)), 0),
    lines: said().length,
  });
  await pause(60_000);
  const all = [measure()];
  const [first] = all;
  assert.ok(first !== undefined);
  for (let minute = 1; minute <= MINUTES; minute++) {
    await pause(60_000);
    const [was, is] = [all.at(-1) ?? first, measure()];
    all.push(is);
    const share = (a: { cpu: number }, b: { cpu: number }): string =>
      (((b.cpu - a.cpu) / (is.at - was.at)) * 100).toFixed(2);
    t.diagnostic(
      `minute ${minute}: xinu-house ${is.house.rss.toFixed(1)} MB ${share(was.house, is.house)} %, ` +
        `xinud ${is.xinud.rss.toFixed(1)} MB ${share(was.xinud, is.xinud)} %, store ${is.store} bytes, ` +
        `log ${is.lines} lines`,
    );
  }
  const last = all.at(-1) ?? first;
  const share = ((last.house.cpu - first.house.cpu) / (last.at - first.at)) * 100;
  const grew = (last.house.rss - first.house.rss) / MINUTES;
  t.diagnostic(`in all: ${share.toFixed(2)} percent of a core, ${grew.toFixed(2)} MB a minute`);
  assert.equal(last.lines, first.lines, said().slice(first.lines).join('\n'));
  assert.ok(last.store <= first.store, `the store grew by ${last.store - first.store} bytes`);
  assert.ok(share <= 0.5, `${share} percent of a core`);
  assert.ok(Math.max(...all.map((x) => x.house.rss)) <= 150, 'more than 150 MB');
  assert.ok(grew <= 0.5, `${grew} MB a minute`);

  // The daemon has the store to itself, so what was written in that time is counted when it has ended.
  d.child.kill('SIGTERM');
  await d.ended;
  const db = new DatabaseSync(join(data, 'xinu.db'));
  t.after(() => db.close());
  for (const table of ['house_log', 'house_state', 'events', 'cards', 'audit_log']) {
    const sql = `SELECT count(*) AS n FROM ${table} WHERE created_at BETWEEN ? AND ?`;
    assert.deepEqual({ ...db.prepare(sql).get(first.when, last.when) }, { n: 0 }, `rows of ${table}`);
  }
});
