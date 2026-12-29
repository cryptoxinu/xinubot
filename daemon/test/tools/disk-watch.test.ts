import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pause } from '../../src/clock.ts';
import { watchDisk, workOf } from '../../src/tools/shell/disk-watch.ts';
import { FakeClock } from '../support/fake-clock.ts';

/** A job whose processes and whose folder the test moves by hand. */
function watched() {
  const clock = new FakeClock();
  const job = { cpu: 10, bytes: 0, counts: 0, over: 0, takesMs: 0 };
  const stop = new AbortController();
  const one = { pid: 7, ppid: 1, name: 'one', started: '1.0', memory: 0 };
  const done = watchDisk(
    {
      ...{ clock, mostBytes: 100, lookMs: 400, work: () => workOf([{ ...one, cpu: job.cpu }]) },
      size: async () => {
        job.counts++;
        if (job.takesMs > 0) await pause(clock, job.takesMs, stop.signal);
        return job.bytes;
      },
    },
    () => job.over++,
    stop.signal,
  );
  return { clock, job, end: () => (stop.abort(), done) };
}

test('disk_watch.at_rest: a server that waits for its next call has its folders left alone', async () => {
  const { clock, job, end } = watched();
  await clock.advance(30_000);
  assert.equal(job.counts, 1);
  // Less than a millisecond of work is the timer of an idle program.
  job.cpu = 10.4;
  await clock.advance(2000);
  assert.equal(job.counts, 1);
  // Whatever a look may have missed is found within a minute all the same.
  job.bytes = 101;
  await clock.advance(30_000);
  assert.deepEqual([job.counts, job.over], [2, 1]);
  await end();
});

test('disk_watch.at_work: after each piece of work it is counted at the next look', async () => {
  const { clock, job, end } = watched();
  await clock.advance(1000);
  for (const cpu of [20, 30, 40]) {
    job.cpu = cpu;
    await clock.advance(800);
  }
  assert.equal(job.counts, 4);
  [job.cpu, job.bytes] = [50, 101];
  await clock.advance(400);
  assert.equal(job.over, 1);
  await end();
});

test('disk_watch.many_files: a count that takes long is a small part of the time, however busy the job is', async () => {
  const { clock, job, end } = watched();
  job.takesMs = 1000;
  for (let n = 0; n < 60; n++) {
    job.cpu += 1000;
    await clock.advance(1000);
  }
  assert.ok(job.counts >= 10 && job.counts <= 13, `${job.counts} counts in a minute`);
  await end();
});

test('disk_watch.who: another process with the same number is other work', () => {
  const at = (started: string): string =>
    workOf([{ pid: 7, ppid: 1, name: 'one', started, memory: 5, cpu: 1 }]);
  assert.notEqual(at('1.0'), at('2.0'));
  assert.notEqual(workOf([]), at('1.0'));
});
