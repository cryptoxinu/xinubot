import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeviceAsks } from '../../src/gateway/device-asks.ts';
import { FakeClock } from '../support/fake-clock.ts';

test('device_asks.left: finishing one question cancels only its reconnect timer', async () => {
  const clock = new FakeClock();
  const asks = new DeviceAsks<{ ok: boolean }>(() => clock);
  const ids: string[] = [];
  const ask = (waitMs: number) =>
    asks.ask({
      deviceId: 'desk',
      waitMs,
      signal: new AbortController().signal,
      tell: (id) => {
        ids.push(id);
      },
    });
  const short = ask(3900);
  const long = ask(10_000);
  asks.left('desk', () => false);
  await clock.advance(3900);
  assert.equal(await short, 'late');
  assert.equal(clock.waiting, 2, 'only the long request and its reconnect timer remain');
  await clock.advance(1100);
  assert.equal(await long, 'left');
  assert.equal(clock.waiting, 0);

  const answered = ask(10_000);
  const stopped = ask(10_000);
  asks.left('desk', () => true);
  asks.answer('desk', ids[2] ?? assert.fail(), { ok: true });
  assert.deepEqual(await answered, { ok: true });
  assert.equal(clock.waiting, 2);
  asks.close();
  assert.equal(await stopped, 'stopped');
  assert.equal(clock.waiting, 0, 'no disconnect check runs after shutdown');
});
