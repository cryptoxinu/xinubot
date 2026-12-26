import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { Apns, type ApnsRequest, readApnsKey } from '../../src/gateway/push/apns.ts';
import type { Clock } from '../../src/ports.ts';
import { FakePush, PUSH_SECRET } from '../support/fake-push.ts';
import { until } from '../support/model-lab.ts';

const push = (id: string): ApnsRequest => ({
  ...{ environment: 'production', token: 'the-phone', topic: 'bot.xinu.test', id, type: 'alert' as const },
  ...{ expiresAt: Date.now() + 60_000, payload: { aps: {} } },
});

/** The real clock, and how many of its timers run. */
function counted(): { clock: Clock; running: Set<object> } {
  const running = new Set<object>();
  const setTimer: Clock['setTimer'] = (ms, fn) => {
    const mark = {};
    running.add(mark);
    const timer = systemClock.setTimer(ms, () => (running.delete(mark), fn()));
    return { cancel: () => (running.delete(mark), timer.cancel()) };
  };
  return { clock: { ...systemClock, setTimer }, running };
}

test('push.connection: when Apple closes it, nothing waits to close it once more', async (t) => {
  const apple = await new FakePush().open(t);
  const { clock, running } = counted();
  const key = () => Promise.resolve(readApnsKey(PUSH_SECRET));
  const apns = new Apns({ clock, key, apple: apple.options });
  assert.deepEqual(await apns.send(push('1')), { was: 'taken' });
  assert.equal(running.size, 1);
  await apple.close();
  await until('the end of the connection', () => running.size === 0);
  apns.close();
});

test('push.connection: what waited for its token while the daemon stopped goes out no more', async (t) => {
  const apple = await new FakePush().open(t);
  const { clock, running } = counted();
  const asked = Promise.withResolvers<ReturnType<typeof readApnsKey>>();
  const apns = new Apns({ clock, key: () => asked.promise, apple: apple.options });
  const sent = apns.send(push('1'));
  apns.close();
  asked.resolve(readApnsKey(PUSH_SECRET));
  assert.deepEqual(await sent, { was: 'again', reason: 'no connection' });
  assert.deepEqual([apple.got.length, running.size], [0, 0]);
  // The module begins once more.
  apns.open();
  assert.deepEqual(await apns.send(push('2')), { was: 'taken' });
  apns.close();
  assert.equal(running.size, 0);
});
