import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sayMetric } from '../../src/say.ts';
import { calls, says } from '../../src/world/story.ts';
import { type World, newWorld } from '../../src/world/world.ts';

const STARTS = 10;
const TURNS = 10;
const megabytes = (w: World): number => [...w.files().values()].reduce((n, f) => n + f.bytes, 0) / 2 ** 20;

test('baseline.startup: from the start of the process to the first request that it takes, ten times', async (t) => {
  const w = await newWorld(t, { mac: false });
  const [times, cpu]: number[][] = [[], []];
  for (let i = 0; i < STARTS; i++) {
    await w.stop();
    const began = performance.now();
    await w.start();
    await w.phone.call('GET', '/inbox');
    times?.push(performance.now() - began);
    cpu?.push((await w.daemon.stats()).cpuMs);
  }
  sayMetric(t, 'ci.startup_ms', Math.max(...(times ?? [])), STARTS);
  sayMetric(t, 'ci.startup_cpu_ms', Math.max(...(cpu ?? [])), STARTS);
  await w.stop();
  const began = performance.now();
  await w.start({ hangs: 'web' });
  await w.phone.call('GET', '/inbox');
  sayMetric(t, 'ci.startup_hung_ms', performance.now() - began);
  assert.equal(times?.length, STARTS);
});

test('baseline.use: memory, disk and processor time of ten turns with a tool', async (t) => {
  const w = await newWorld(t, {
    mac: false,
    mail: `From: Sam. ${'The lantern hangs by the gate. '.repeat(170)}`,
    turns: Array.from({ length: TURNS }, () => [calls('fixture_read', { op: 'read' }), says('Read.')]).flat(),
  });
  await w.later(2 * 60_000);
  const cold = await w.daemon.stats();
  const disk = megabytes(w);
  sayMetric(t, 'ci.rss_cold', cold.rssMb);
  sayMetric(t, 'ci.disk_new', disk);
  const thread = await w.thread();
  let most = cold.rssMb;
  for (let n = 1; n <= TURNS; n++) {
    await w.runIs((await w.phone.send(thread, `Turn ${n}: what came in?`))['runId'] as string, 'succeeded');
    most = Math.max(most, (await w.daemon.stats()).rssMb);
  }
  w.provider.check();
  const used = await w.daemon.stats();
  sayMetric(t, 'ci.rss_used', most, TURNS);
  sayMetric(t, 'ci.turn_cpu_ms', (used.cpuMs - cold.cpuMs) / TURNS, TURNS);
  // What it still holds then is the same on every computer, and grows only when something is kept that should not be.
  sayMetric(t, 'ci.held_used', (await w.daemon.stats('whole')).heldMb, TURNS);
  // After an orderly end nothing of the write-ahead log is counted twice.
  await w.stop();
  sayMetric(t, 'ci.disk_turn', Math.max(0, megabytes(w) - disk) / TURNS, TURNS);
});
