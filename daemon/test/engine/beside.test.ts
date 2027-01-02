import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guestStep } from '../../src/store/guests.ts';
import { atWork, engineStart, queueRun } from '../support/engine-start.ts';
import { DEVICE, typed } from '../support/temp-store.ts';

test('beside.crash: a stop that a kill cuts off ends the work, and only a hard word what was asked beside it', async (t) => {
  for (const [word, ends] of [
    ['Hold on', false],
    ['Stop', true],
  ] as const)
    await t.test(word, async (t) => {
      const x = await engineStart(t);
      const work = await atWork(x);
      const side = await atWork(x, () => {
        x.e.queue.close();
        const id = queueRun(x, { thread: x.thread(), parent: work.run.id, source: 'bot', attended: true });
        x.tx((tx) =>
          tx
            .prepare("UPDATE runs SET root_id = id, link = 'consult', link_step = ? WHERE id = ?")
            .run([guestStep(`msg_${'0'.repeat(26)}`, 'primary'), id]),
        );
        x.e.queue.begin();
      });
      x.tx((tx) =>
        tx.acceptOwnerMessage({
          ...{ deviceId: DEVICE, clientOpId: 'stop', threadId: work.run.threadId, blocks: typed(word) },
          stops: work.run.id,
        }),
      );
      await x.crash();
      assert.deepEqual(
        [x.run(work.run.id).state, x.run(side.run.id).state === 'cancelled'],
        ['cancelled', ends],
      );
    });
});
