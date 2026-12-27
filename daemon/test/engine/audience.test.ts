import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import {
  type Audience,
  audienceOfAutomation,
  audienceOfRun,
} from '../../src/engine/automation-visibility.ts';
import { type EngineTest, engineStart, queueRun } from '../support/engine-start.ts';

const [PHONE, MAC] = ['dev_phone', 'dev_mac'];

async function lab(t: TestContext) {
  const x: EngineTest = await engineStart(t);
  const thread = (privateTo?: string): string => {
    const id = x.thread();
    x.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([privateTo ?? null, id]));
    return id;
  };
  return {
    ...{ x, thread },
    /** An automation that was asked for in one thread and works in another. */
    automation: (slug: string, asked: string | null, works: string | null): void => {
      x.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, unread_count, failure_count,
               budget_hits, holds, space, per_run_micro, per_day_micro, created_at, origin_thread, thread_id)
             VALUES ('primary', ?, 's', 1, 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 1, 1, 0, ?, ?)`,
          )
          .run([slug, asked, works]),
      );
    },
    ofRun: (id: string): Audience => x.store.readTx((r) => audienceOfRun(r, id)),
    of: (slug: string): Audience => x.store.readTx((r) => audienceOfAutomation(r, { bot: 'primary', slug })),
  };
}

test('audience.run: a run works for whoever sees its thread and those of the runs above it', async (t) => {
  const { x, thread, ofRun } = await lab(t);
  const open = queueRun(x, { thread: thread(), source: 'owner' });
  const own = queueRun(x, { thread: thread(PHONE), source: 'owner' });
  assert.equal(ofRun(open), 'space');
  assert.deepEqual(ofRun(own), { device: PHONE });
  const child = queueRun(x, { thread: thread(), parent: own, source: 'delegate' });
  assert.deepEqual(ofRun(child), { device: PHONE }, 'a helper in a shared thread');
  const grandchild = queueRun(x, { thread: thread(), parent: child, source: 'delegate' });
  assert.deepEqual(ofRun(grandchild), { device: PHONE });
  assert.equal(ofRun(queueRun(x, { thread: thread(MAC), parent: own, source: 'delegate' })), 'nobody');
  assert.equal(ofRun('run_that_is_not_there'), 'nobody');
});

test('audience.automation: it is of the device in whose private talk it was asked for, wherever it works', async (t) => {
  const { x, thread, automation, ofRun, of } = await lab(t);
  automation('open', thread(), thread());
  automation('own', thread(PHONE), thread());
  automation('told', null, thread(PHONE));
  automation('both', thread(PHONE), thread(MAC));
  automation('lost', 'thr_that_is_gone', null);
  const all = {
    open: 'space',
    own: { device: PHONE },
    told: { device: PHONE },
    both: 'nobody',
    lost: 'nobody',
  };
  for (const [slug, audience] of Object.entries(all)) {
    assert.deepEqual(of(slug), audience, slug);
    const run = queueRun(x, { thread: thread(), automation: slug });
    assert.deepEqual(ofRun(run), audience, slug);
    const child = queueRun(x, { thread: thread(), parent: run, source: 'delegate' });
    assert.deepEqual(ofRun(child), audience, `a helper of ${slug}`);
  }
  assert.equal(of('never'), 'nobody');
});
