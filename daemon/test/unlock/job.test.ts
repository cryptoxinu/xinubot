import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { unlockModule } from '../../src/unlock/module.ts';
import { OpenApp, typed } from '../support/open-app.ts';
import { paired } from '../support/paired.ts';

// R-707: a job that the owner ordered goes on, whatever comes while their app is closed.

async function lab(t: TestContext) {
  const p = await paired(t, { modules: [unlockModule()] });
  const thread = p.g.thread();
  const open = async (): Promise<OpenApp> => {
    const app = new OpenApp(p.phone, () => p.g.clock.now());
    await app.open();
    return app;
  };
  const app = await open();
  const { runId } = await app.say(thread, 'Plan the trip to Rome and book the train');
  const job = runId as string;
  // The run is at work and has read what began it.
  p.g.host.store.tx((x) => {
    x.prepare("UPDATE runs SET state = 'running' WHERE id = ?").run([job]);
    x.prepare('UPDATE messages SET run_id = ? WHERE thread_id = ?').run([job, thread]);
  });
  await app.end();
  await p.g.clock.advance(20 * 60_000);
  return {
    ...{ ...p, thread, job, open },
    state: (id: string) => p.g.rows('SELECT state FROM runs WHERE id = ?', id)[0]?.['state'],
    waiting: async () => (await p.phone.call('GET', '/lock/held'))['held'] as JsonObject[],
    /** What the job will read next. */
    unread: () =>
      p.g.rows("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL", thread),
  };
}

test('unlock.job: a word from a closed app waits by itself, the job goes on, and the yes lets it join', async (t) => {
  const x = await lab(t);
  for (const way of ['notice', 'siri', 'widget']) {
    const { runId } = await x.phone.send(x.thread, `also add the hotel, by ${way}`, { way });
    assert.notEqual(runId, x.job);
  }
  const steer = await x.phone.call('POST', `/runs/${x.job}/steer`, {
    ...{ clientOpId: randomUUID(), blocks: typed('and a car') as unknown as JsonObject[], way: 'siri' },
  });
  assert.notEqual(steer['runId'], x.job);
  assert.equal(x.state(x.job), 'running');
  assert.deepEqual(x.unread(), [], 'the job reads none of them');
  const held = await x.waiting();
  assert.equal(held.length, 4);
  assert.equal(held[0]?.['asks'], 'also add the hotel, by notice');
  const app = await x.open();
  const carried = await app.carry(held[0]?.['id'] as string, 'also add the hotel, by notice');
  assert.equal(carried['threadId'], x.thread);
  assert.deepEqual(
    x.unread().map((m) => m['id']),
    [carried['messageId']],
    'now it is a word to the job',
  );
  assert.equal(x.state(x.job), 'running');
});

test('unlock.job: a plain “stop” ends it at once by any way, also with the app closed', async (t) => {
  const x = await lab(t);
  const { runId } = await x.phone.send(x.thread, 'stop', { way: 'siri' });
  assert.equal(runId, x.job);
  assert.equal(x.state(x.job), 'cancelled');
  assert.deepEqual(await x.waiting(), []);
});

test('unlock.job: “wait” by a text message stops the bot, and is not kept as a request', async (t) => {
  const x = await lab(t);
  const id = x.g.host.store.tx((at) =>
    x.g.host.port('heldRequests').hold(at, {
      ...{ way: 'text', who: 'You, by text', address: '+12125550101', bot: 'primary', space: 'work' },
      blocks: typed('Wait!'),
    }),
  );
  assert.equal(id, null);
  await Promise.resolve();
  assert.equal(x.state(x.job), 'cancelled');
  assert.deepEqual(await x.waiting(), []);
});

test('unlock.job: with nothing at work a question from a closed app is taken as before', async (t) => {
  const x = await lab(t);
  const other = x.g.thread();
  await x.phone.send(other, 'what is on today', { way: 'widget' });
  await x.phone.send(other, 'and tomorrow', { way: 'widget' });
  assert.equal(x.g.rows('SELECT id FROM runs WHERE thread_id = ?', other).length, 1);
  assert.deepEqual(await x.waiting(), []);
});
