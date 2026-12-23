import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settle } from '../support/fake-clock.ts';
import { fakeModule, fakeStart } from '../support/fake-start.ts';

test('stop.deadline: a module that never stops is left behind after 10 seconds, and the next start is clean', async (t) => {
  const f = fakeStart(t);
  const stopped: string[] = [];
  const began = f.clock.now();
  const daemon = await f.start([
    fakeModule('engine', { core: true, stop: () => Promise.resolve(void stopped.push('engine')) }),
    fakeModule('stuck', { stop: () => new Promise(() => undefined) }),
    fakeModule('broken', { stop: () => Promise.reject(new Error('no')) }),
    fakeModule('mail', {
      stop: (deadline) => Promise.resolve(void stopped.push(`mail ${deadline - began}`)),
    }),
  ]);
  const store = f.host?.store;
  store?.tx((tx) => tx.append({ type: 'system.paused', payload: { by: 'owner' } }));
  let over = false;
  const stop = daemon.stop().then(() => (over = true));
  assert.equal(daemon.stop(), daemon.stop());
  await f.clock.advance(9_999);
  assert.deepEqual([over, f.serving, stopped], [false, false, ['mail 10000']]);
  await f.clock.advance(1);
  await stop;
  assert.deepEqual(stopped, ['mail 10000', 'engine']);
  assert.throws(() => store?.head());
  for (const name of ['stuck', 'broken']) {
    assert.ok(
      f.lines.some((l) => l.includes('stop.failed') && l.includes(name)),
      name,
    );
  }
  await f.start([]);
  assert.equal(f.host?.store.head().seq, 1);
});

test('stop.deadline: a try under way is told, and none begins after it', async (t) => {
  const f = fakeStart(t);
  let live: () => boolean = () => false;
  const began: string[] = [];
  const daemon = await f.start([
    fakeModule('working', {
      work: (_, tried) => {
        live = () => tried.live();
        return new Promise((resolve) => tried.signal.addEventListener('abort', () => resolve()));
      },
    }),
    fakeModule('later', { work: () => Promise.resolve(void began.push('later')) }),
  ]);
  await f.clock.advance(0);
  assert.ok(live());
  await daemon.stop();
  await settle();
  assert.equal(live(), false);
  assert.equal(await daemon.need('later'), 'off');
  daemon.resume();
  await f.clock.advance(120_000);
  assert.deepEqual(began, []);
});
