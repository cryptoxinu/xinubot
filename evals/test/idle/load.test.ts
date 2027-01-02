import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { sayMetric } from '../../src/say.ts';
import { says } from '../../src/world/story.ts';
import { type World, newWorld } from '../../src/world/world.ts';

const MINUTE_MS = 60_000;
/** Long enough that one timer a second, or a file written each few seconds, is seen. */
const QUIET_MS = 20_000;
/** A job of one minute writes its end well within this. */
const REST_MS = 1000;

/** Every request that a model got, for a run or for memory. */
const asked = (w: World): number => w.provider.seen.length + w.provider.readings.length;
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
  await rests(w);
  return w;
}
const rests = (w: World): Promise<void> =>
  w.sees('the jobs of the last minute have ended', async () => {
    const before = w.files();
    await new Promise((resolve) => setTimeout(resolve, REST_MS));
    return changed(before, w.files()).length === 0;
  });
/** When each job is due next, by the rows. */
const dues = async (w: World): Promise<Map<string, number>> =>
  new Map(
    (await w.rows('SELECT name, next_due_at FROM system_jobs')).map((r) => [
      String(r['name']),
      Number(r['next_due_at']),
    ]),
  );
/**
 * Past the last job of the day and of the week. The clock begins at the time that it is, and a job of the day writes its
 * next due time when it runs, as it should: a test that rests at that moment would see it.
 */
const pastTheJobs = async (w: World): Promise<void> =>
  w.later(Math.max(...(await dues(w)).values()) - w.clock.now() + MINUTE_MS);

test('idle.quiet: between its jobs of each minute it uses no processor, writes nothing and starts nothing', async (t) => {
  const w = await settled(t);
  await pastTheJobs(w);
  await rests(w);
  const [files, before, requests] = [w.files(), await w.daemon.stats(), asked(w)];
  await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
  const after = await w.daemon.stats();
  const share = (after.cpuMs - before.cpuMs) / QUIET_MS;
  const written = changed(files, w.files());
  sayMetric(t, 'idle.cpu_share', share);
  sayMetric(t, 'idle.quiet_writes', written.length);
  assert.deepEqual(written, []);
  assert.equal(asked(w), requests);
  assert.equal(w.children(), 0);
  // Its share of one processor. A timer that runs all the time is many times this.
  assert.ok(share <= 0.01, `it used ${(share * 100).toFixed(2)} percent of a processor`);
});

test('idle.hour: an hour goes by without a request to a model, a run or a process', async (t) => {
  const w = await settled(t);
  const count = async (table: string): Promise<number> =>
    Number((await w.one(`SELECT count(*) AS n FROM ${table}`))['n']);
  const requests = asked(w);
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
  sayMetric(t, 'idle.model_calls', asked(w) - requests + (await count('usage')) - usage);
  sayMetric(t, 'idle.children', children);
  sayMetric(t, 'idle.hour_writes', writes);
  assert.equal(asked(w), requests);
  assert.deepEqual([await count('runs'), await count('usage')], [runs, usage]);
  assert.equal(children, 0);
});

test('idle.writes: an hour at rest with the app open writes no row but the due time of the longer jobs', async (t) => {
  const w = await settled(t);
  const changes = async (): Promise<number> => Number((await w.one('SELECT total_changes() AS n'))['n']);
  const quiet = async (): Promise<void> => {
    let before = -1;
    await w.sees('nothing is written any more', async () => {
      // Two reads can agree while an earlier job is still running. Let the daemon advance each due
      // ten-minute timer before the test moves its clock again.
      const due = await w.rows(
        "SELECT name FROM system_jobs WHERE schedule = 'every@10m' AND next_due_at <= ?",
        w.clock.now(),
      );
      if (due.length > 0) return false;
      const now = await changes();
      const same = now === before;
      before = now;
      return same;
    });
  };
  // Each has run once then, and none of them falls into the hour that is counted.
  await pastTheJobs(w);
  await quiet();
  // With the app open, the files of the owner are looked at each minute.
  w.phone.drop();
  await w.phone.connect();
  w.phone.presence('active');
  // In two steps, as a connection that is silent for 45 seconds is given up.
  const minutePasses = async (): Promise<void> => {
    for (let half = 0; half < 2; half++) {
      await w.later(MINUTE_MS / 2);
      await quiet();
    }
  };
  await minutePasses();
  const from = await changes();
  let last = await dues(w);
  const due = new Map<string, number>();
  for (let minute = 0; minute < 60; minute++) {
    await minutePasses();
    const now = await dues(w);
    for (const [name, at] of now) if (at !== last.get(name)) due.set(name, (due.get(name) ?? 0) + 1);
    last = now;
  }
  const times = [...due.values()].reduce((n, x) => n + x, 0);
  const rows = (await changes()) - from - times;
  sayMetric(t, 'idle.hour_rows', rows);
  assert.equal(rows, 0, `beside the due times of ${JSON.stringify([...due])}`);
  // The most frequent of them runs each ten minutes. One that wrote each minute would be here 60 times.
  assert.equal(Math.max(...due.values()), 6, JSON.stringify([...due]));

  // It was awake all that time: what somebody changes on the disk is still found within the minute.
  appendFileSync(join(w.root, 'home/bots/primary/SOUL.md'), '\nSomebody else wrote this.\n');
  await minutePasses();
  await w.sees('the owner is asked about it', async () => {
    const found = await w.rows("SELECT 1 FROM proposals WHERE kind = 'home_edit' AND origin = 'untrusted'");
    return found.length === 1;
  });
});
