import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { unlockModule } from '../../src/unlock/module.ts';
import { OpenApp, typed } from '../support/open-app.ts';
import { fakeModule } from '../support/fake-start.ts';
import { paired } from '../support/paired.ts';
import { FakeLabels } from '../support/policy-start.ts';

// R-707: a job that the owner ordered goes on, whatever comes while their app is closed.

async function lab(t: TestContext) {
  const labels = fakeModule('labels', { wire: (h) => h.provide('labels', new FakeLabels()) });
  const p = await paired(t, { modules: [labels, unlockModule()] });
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
  await p.g.clock.advance(20 * 60_000);
  return {
    ...{ ...p, thread, job, open },
    state: (id: string) => p.g.rows('SELECT state FROM runs WHERE id = ?', id)[0]?.['state'],
    /** What the job will read next. */
    unread: () =>
      p.g.rows("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL", thread),
  };
}

test('unlock.job: what a closed app asks at an ordered job is answered in one talk of its own, and the job goes on', async (t) => {
  const x = await lab(t);
  const talks = new Set<unknown>();
  for (const way of ['notice', 'siri', 'widget']) {
    const { runId, threadId } = await x.phone.send(x.thread, `also add the hotel, by ${way}`, { way });
    assert.notEqual(runId, x.job);
    talks.add(threadId);
  }
  const steer = await x.phone.call('POST', `/runs/${x.job}/steer`, {
    ...{ clientOpId: randomUUID(), blocks: typed('and a car') as unknown as JsonObject[], way: 'siri' },
  });
  talks.add(steer['threadId']);
  const [talk, ...more] = [...talks] as string[];
  assert.ok(talk !== undefined && talk !== x.thread);
  assert.equal(more.length, 0, 'all of them in the same one');
  assert.ok(x.g.engine.told.includes(`notify ${talk}`));
  assert.equal(x.state(x.job), 'running');
  assert.deepEqual(x.unread(), [], 'the job reads none of them');
  const [made] = x.g.rows('SELECT forked_from, bot, space FROM threads WHERE id = ?', talk);
  assert.deepEqual(made, { forked_from: x.thread, bot: 'primary', space: 'work' });
  // What the owner says in their open app is a word to the job.
  const app = await x.open();
  const mine = await app.say(x.thread, 'and take the early train');
  assert.equal(mine['threadId'], undefined);
  assert.equal(x.unread().length, 1);
});

test('unlock.job: what the open app says joins no work of a request that waits, and both know what was said', async (t) => {
  const x = await lab(t);
  const thread = x.g.thread();
  const { runId } = await x.phone.send(thread, 'Order ten lamps', { way: 'siri' });
  const asked = runId as string;
  const take = (run: string, talk: string): void => {
    x.g.host.store.tx((t) => {
      t.prepare("UPDATE runs SET state = 'needs_owner' WHERE id = ?").run([run]);
      t.prepare('UPDATE messages SET run_id = ? WHERE thread_id = ? AND run_id IS NULL').run([run, talk]);
    });
  };
  take(asked, thread);
  const app = await x.open();
  const mine = await app.say(thread, 'Write Anna that I am late');
  assert.ok(typeof mine['threadId'] === 'string' && mine['threadId'] !== thread);
  assert.notEqual(mine['runId'], asked);
  assert.ok(x.g.engine.told.includes(`notify ${mine['threadId']}`));
  const own = x.g.rows("SELECT run_id FROM messages WHERE thread_id = ? AND role = 'owner'", thread);
  assert.deepEqual(own, [{ run_id: asked }], 'nothing of theirs stands behind that run');
  assert.match(
    String(
      x.g.rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'system'", thread)[0]?.['blocks'],
    ),
    /still waits here for your answer/,
  );
  // More of theirs goes there too, and more from outside stays with the request.
  assert.equal((await app.say(thread, 'and Ben'))['threadId'], mine['threadId']);
  assert.equal((await x.phone.send(thread, 'and a table', { way: 'siri' }))['threadId'], undefined);
});

test('unlock.job: a plain “stop” ends it at once by any way, also with the app closed', async (t) => {
  const x = await lab(t);
  const { runId } = await x.phone.send(x.thread, 'stop', { way: 'siri' });
  assert.equal(runId, x.job);
  assert.equal(x.state(x.job), 'cancelled');
});

test('unlock.job: with nothing at work a question from a closed app is taken as before', async (t) => {
  const x = await lab(t);
  const other = x.g.thread();
  await x.phone.send(other, 'what is on today', { way: 'widget' });
  await x.phone.send(other, 'and tomorrow', { way: 'widget' });
  assert.equal(x.g.rows('SELECT id FROM runs WHERE thread_id = ?', other).length, 1);
});
