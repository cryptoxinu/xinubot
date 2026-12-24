import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { sayMetric } from '../../src/say.ts';
import { says } from '../../src/world/story.ts';
import { type World, newWorld } from '../../src/world/world.ts';

const MINUTE_MS = 60_000;
/** Long enough that one timer a second, or a file written each few seconds, is seen. */
const QUIET_MS = 20_000;
/** A job of one minute writes its end well within this. */
const REST_MS = 1000;

const changed = (a: ReturnType<World['files']>, b: ReturnType<World['files']>): string[] =>
  [...b].filter(([name, f]) => a.get(name)?.at !== f.at).map(([name]) => name);

/**
 * A daemon that has answered once, with a phone and a Mac on the line. Its parts begin within the first minute, and the
 * clock goes on only when each has come to its end: a part has ten seconds of this clock. After eleven minutes the jobs
 * of each minute and of ten have just run.
 */
async function settled(t: TestContext): Promise<World> {
  const w = await newWorld(t, { turns: [says('Hello.')] });
  await w.runIs(await w.ask('Hello?'), 'succeeded');
  await w.phone.connect();
  await w.mac.connect();
  await w.later(MINUTE_MS);
  await w.sees('every part has begun and nothing runs beside the daemon', async () => {
    const { components } = (await w.phone.call('GET', '/health')) as { components: { state: string }[] };
    return components.every((c) => c.state !== 'starting') && w.children() === 0;
  });
  for (let i = 0; i < 10; i++) await w.later(MINUTE_MS);
  await w.sees('the jobs of the last minute have ended', async () => {
    const before = w.files();
    await new Promise((resolve) => setTimeout(resolve, REST_MS));
    return changed(before, w.files()).length === 0;
  });
  return w;
}
test('idle.quiet: between its jobs of each minute it uses no processor, writes nothing and starts nothing', async (t) => {
  const w = await settled(t);
  const [files, before, requests] = [w.files(), await w.daemon.stats(), w.provider.seen.length];
  await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
  const after = await w.daemon.stats();
  const share = (after.cpuMs - before.cpuMs) / QUIET_MS;
  const written = changed(files, w.files());
  sayMetric(t, 'idle.cpu_share', share);
  sayMetric(t, 'idle.quiet_writes', written.length);
  assert.deepEqual(written, []);
  assert.equal(w.provider.seen.length, requests);
  assert.equal(w.children(), 0);
  // Its share of one processor. A timer that runs all the time is many times this.
  assert.ok(share <= 0.01, `it used ${(share * 100).toFixed(2)} percent of a processor`);
});

test('idle.hour: an hour goes by without a request to a model, a run or a process', async (t) => {
  const w = await settled(t);
  const count = async (table: string): Promise<number> =>
    Number((await w.one(`SELECT count(*) AS n FROM ${table}`))['n']);
  const requests = w.provider.seen.length;
  const [runs, usage, files] = [await count('runs'), await count('usage'), w.files()];
  let children = 0;
  let writes = 0;
  let last = files;
  for (let minute = 0; minute < 60; minute++) {
    await w.later(MINUTE_MS);
    children = Math.max(children, w.children());
    const now = w.files();
    writes += changed(last, now).length;
    last = now;
  }
  sayMetric(t, 'idle.model_calls', w.provider.seen.length - requests + (await count('usage')) - usage);
  sayMetric(t, 'idle.children', children);
  sayMetric(t, 'idle.hour_writes', writes);
  assert.equal(w.provider.seen.length, requests);
  assert.deepEqual([await count('runs'), await count('usage')], [runs, usage]);
  assert.equal(children, 0);
});
