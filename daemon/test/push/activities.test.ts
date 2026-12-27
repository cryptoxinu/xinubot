import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { LONGEST_MS, STALE_MS, STEP_MS } from '../../src/gateway/push/activities.ts';
import { FakePush, PUSH_SECRET, PhoneBox, type Pushed } from '../support/fake-push.ts';
import { type PushLab, pushLab } from '../support/push-lab.ts';
import { until } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const TOPIC = 'bot.xinu.test.push-type.liveactivity';
const FOLLOWS = { kind: 'live_activity', topic: TOPIC };
interface Aps {
  timestamp: number;
  event: string;
  'content-state': { state: string; stepsDone: number; asOf: number };
  'stale-date'?: number;
  'dismissal-date'?: number;
}
const activities = (apple: FakePush): Pushed[] =>
  apple.got.filter((p) => p.headers['apns-push-type'] === 'liveactivity');
const apsOf = (p: Pushed | undefined): Aps => p?.payload['aps'] as unknown as Aps;
const stands = (apple: FakePush): [string, string, number][] =>
  activities(apple).map((p) => {
    const { event, 'content-state': s } = apsOf(p);
    return [event, s.state, s.stepsDone];
  });

/** A phone that follows a run. */
async function following(t: TestContext): Promise<{ x: PushLab; run: string; step: () => void }> {
  const x = await pushLab(t);
  const run = x.run(x.g.thread());
  let n = 0;
  await x.register(x.phone, 'the-activity', { ...FOLLOWS, runId: run });
  await until(() => activities(x.apple).length === 1);
  return {
    ...{ x, run },
    step() {
      n += 1;
      x.g.host.store.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO steps (id, run_id, n, kind, labels, status, started_at, created_at)
             VALUES (?, ?, ?, 'tool', '{}', 'done', 0, 0)`,
          )
          .run([`stp_${String(n).padStart(26, '0')}`, run, n]),
      );
    },
  };
}
const state = (x: PushLab, runId: string, to: 'running' | 'needs_owner', needs: string | null = null): void =>
  x.g.host.store.tx((tx) => {
    const threadId = String(
      tx.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId])?.['thread_id'],
    );
    tx.prepare('UPDATE runs SET state = ?, needs = ? WHERE id = ?').run([to, needs, runId]);
    tx.append({ type: 'run.state', threadId, payload: { runId, state: to } });
  });
const addresses = (x: PushLab): number =>
  x.g.rows("SELECT token FROM push_tokens WHERE kind = 'live_activity'").length;

test('ActivityPayload: the started daemon tells a followed run by codes and numbers alone, up to its end', async (t) => {
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(
          factsOf({ target: { to: 'the board' }, payload: new TextEncoder().encode('At noon') }),
        ),
    },
  );
  const turns: Turn[] = [
    { events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'hi' } } }, { stop: 'tool_calls' }] },
    { events: [{ text: 'It is sent.' }, { stop: 'end' }] },
  ];
  const apple = await new FakePush().open(t);
  const d = await wholeDaemon(t, turns, {
    ...{ tools: [post], apple: apple.options },
    secrets: { 'push.apns': PUSH_SECRET },
  });
  assert.equal(await d.ask(await d.thread(), 'Tell them.'), 'needs_owner', d.lines.slice(-8).join(''));
  const runId = String(d.rows('SELECT id FROM runs')[0]?.['id']);
  // The owner taps "Follow" on the phone, which gives the address of the new activity.
  await d.phone.change('POST', '/push/register', {
    ...{ ...FOLLOWS, token: 'the-activity', environment: 'production', runId },
    pushKey: new PhoneBox().pushKey,
  });
  await until(() => activities(apple).length === 1);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  await until(() => stands(apple).some(([event]) => event === 'end'));

  const told = stands(apple);
  assert.deepEqual(told[0], ['update', 'needs_owner', 0]);
  assert.deepEqual(told.at(-1), ['end', 'succeeded', 1]);
  for (const { payload, headers, token } of activities(apple)) {
    assert.equal(token, 'the-activity');
    assert.equal(headers['apns-topic'], TOPIC);
    assert.deepEqual(Object.keys(payload), ['aps']);
    const aps = payload['aps'] as JsonObject;
    const known = ['timestamp', 'event', 'content-state', 'stale-date', 'dismissal-date'];
    assert.deepEqual(
      Object.keys(aps).filter((k) => !known.includes(k)),
      [],
    );
    assert.deepEqual(Object.keys(aps['content-state'] as JsonObject).sort(), ['asOf', 'state', 'stepsDone']);
    assert.doesNotMatch(JSON.stringify(payload), /board|noon|Tell|sent\./);
  }
  // After the end nobody follows any more.
  await until(() => d.rows("SELECT 1 FROM push_tokens WHERE kind = 'live_activity'").length === 0);
});

test('activities: a step is told at most every 30 seconds, and what the owner has to do at once', async (t) => {
  const { x, run, step } = await following(t);
  assert.deepEqual(stands(x.apple), [['update', 'running', 0]]);
  const first = apsOf(activities(x.apple)[0]);
  const now = x.g.clock.now();
  assert.equal(first.timestamp, Math.floor(now / 1000));
  assert.equal(first['stale-date'], Math.floor((now + STALE_MS) / 1000));
  // As Swift reads a date.
  assert.equal(first['content-state'].asOf, Math.floor((now - Date.UTC(2001, 0, 1)) / 1000));

  step();
  step();
  await x.g.clock.advance(STEP_MS - 1000);
  await x.calm();
  assert.equal(activities(x.apple).length, 1);
  await x.g.clock.advance(1000);
  await until(() => activities(x.apple).length === 2);
  assert.deepEqual(stands(x.apple)[1], ['update', 'running', 2]);
  assert.equal(activities(x.apple)[1]?.headers['apns-priority'], '5');

  state(x, run, 'needs_owner', 'question');
  await until(() => activities(x.apple).length === 3);
  assert.deepEqual(stands(x.apple)[2], ['update', 'needs_owner', 2]);
  assert.equal(activities(x.apple)[2]?.headers['apns-priority'], '10');

  // It waits for a helper, so for the owner it is at work.
  state(x, run, 'needs_owner', 'child');
  await until(() => activities(x.apple).length === 4);
  assert.deepEqual(stands(x.apple)[3], ['update', 'running', 2]);

  x.ends(run, 'The secret answer');
  await until(() => activities(x.apple).length === 5);
  assert.deepEqual(stands(x.apple)[4], ['end', 'succeeded', 2]);
  assert.doesNotMatch(JSON.stringify(activities(x.apple).map((p) => p.payload)), /secret answer/);
  await until(() => addresses(x) === 0);
});

test('activities: one that the phone has ended, or that is private to another device, is told nothing more', async (t) => {
  const { x, run } = await following(t);
  x.apple.next.push({ status: 410, reason: 'Unregistered' });
  state(x, run, 'needs_owner', 'question');
  await until(() => addresses(x) === 0);
  const sent = activities(x.apple).length;
  state(x, run, 'running');
  await x.calm();
  assert.equal(activities(x.apple).length, sent);
  // The run goes on without anybody who follows it.
  assert.equal(x.g.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'], 'running');

  x.g.host.store.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'dev_another'").run([]));
  await x.register(x.phone, 'another-activity', { ...FOLLOWS, runId: run });
  await until(() => addresses(x) === 0);
  assert.equal(activities(x.apple).length, sent);
});

test('activities: it ends before the system of the phone would end it, and the run goes on', async (t) => {
  const { x, run } = await following(t);
  const hasEnded = (): boolean => stands(x.apple).some(([event]) => event === 'end');
  await x.g.clock.advance(LONGEST_MS - STEP_MS);
  await x.calm();
  assert.equal(hasEnded(), false);
  // The next look is planned when Apple has answered the one before, so time goes on in between.
  for (let n = 0; n < 20 && !hasEnded(); n++) {
    await x.g.clock.advance(STEP_MS);
    await x.calm();
  }
  await until(hasEnded);
  assert.deepEqual(stands(x.apple).at(-1), ['end', 'running', 0]);
  await until(() => addresses(x) === 0);
  assert.equal(x.g.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'], 'running');
});
