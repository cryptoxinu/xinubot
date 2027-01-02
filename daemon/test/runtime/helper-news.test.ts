import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DECLINED, noteDecline } from '../../src/runtime/declined.ts';
import { unread } from '../../src/runtime/input.ts';
import { atWork, engineStart, queueRun } from '../support/engine-start.ts';

/** At the seam: no tool starts a helper yet. */
test('told.helper: whoever gave the task reads that it was turned down, and by which models', async (t) => {
  const x = await engineStart(t);
  const parent = await atWork(x);
  const ends = async (reason: string, by: string[]): Promise<string> => {
    const child = await atWork(x, () =>
      queueRun(x, { thread: x.thread(), parent: parent.run.id, source: 'delegate' }),
    );
    x.tx((tx) => {
      for (const model of by)
        noteDecline(tx, child.run.id, { declined: 'words', ref: { provider: 'fake', model }, at: 1 });
    });
    await child.end({ state: 'failed', reason });
    const news = x.f.store?.readTx((r) => unread(r, parent.run, undefined)) ?? [];
    return JSON.stringify(news.at(-1)?.parts);
  };
  assert.match(
    await ends(DECLINED, ['main', 'second']),
    /has ended its task \(\w+\): failed\. main and second turned it down, and nobody else was asked\./,
  );
  // One that went on after a refusal and broke later was not turned down.
  assert.doesNotMatch(await ends('error', ['main']), /turned it down/);
  await parent.end();
});
