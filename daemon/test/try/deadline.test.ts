import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TryChild } from '../../src/try/child.ts';
import { Door } from '../../src/try/door.ts';
import { TRY_MS, TryFolder } from '../../src/try/folder.ts';
import { TryOut } from '../../src/try/out.ts';
import { wantedIn } from '../../src/try/wanted.ts';
import { until } from '../support/model-lab.ts';
import { TRIES, inTry, refused, tryIsGone, tryOut, tryStatus } from '../support/try-out.ts';
import { again, gone, used } from '../support/try-used.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const own = (d: WholeDaemon): TryOut => d.host.port('tryOut') as TryOut;
const idOf = (d: WholeDaemon): string => new TryFolder(d.root).note()?.id ?? assert.fail('no copy');

/** Hold just the next look. Starting another copy or reserving its room need not wait for this one. */
function disk() {
  const held = Promise.withResolvers<number>();
  let looks = 0;
  const free = (): Promise<number> => (++looks === 1 ? held.promise : TRIES.free());
  return { tries: { ...TRIES, free }, held, looks: () => looks };
}

for (const result of ['held', 'rejected'])
  test(`try.deadline: the copy expires while the resume disk check is ${result}`, async (t) => {
    const first = await used(t);
    await first.stop();
    const { tries, held, looks } = disk();
    const d = await again(t, first, { tries });
    assert.equal(looks(), 1);
    t.mock.method(own(d), 'tidy', () => Promise.resolve());
    try {
      if (result === 'rejected') {
        held.reject(new Error('disk unavailable'));
        await until('the failed check was reported', () => d.lines.some((l) => l.includes('try.resume')));
      }
      await d.waited(TRY_MS);
      // No status read or hourly job to do the timer's work.
      assert.equal(d.store.readTx(wantedIn), null, 'resume kept the deadline');
      await gone(d);
    } finally {
      held.resolve(await TRIES.free());
    }
  });

test('try.deadline: tidy removes an expired copy without asking the disk', async (t) => {
  let fails = false;
  const free = (): Promise<number> => (fails ? Promise.reject(new Error('disk unavailable')) : TRIES.free());
  const d = await used(t, { tries: { ...TRIES, free } });
  fails = true;
  d.setClock(TRY_MS);
  await own(d).tidy();
  await gone(d);
});

test('try.deadline: a resume released after stop opens no door and starts no child', async (t) => {
  const first = await used(t);
  const id = idOf(first);
  await first.stop();
  const { tries, held, looks } = disk();
  const resumes = t.mock.method(TryOut.prototype, 'resume').mock;
  const listens = t.mock.method(Door.prototype, 'listen').mock;
  const starts = t.mock.method(TryChild.prototype, 'isUp').mock;
  const d = await again(t, first, { tries });
  assert.equal(looks(), 1);
  await own(d).stop();
  held.resolve(await TRIES.free());
  await resumes.calls[0]?.result;
  await until('the resume has settled', () => own(d).status().state !== 'making', 90_000);
  assert.deepEqual([listens.callCount(), starts.callCount()], [0, 0]);
  assert.deepEqual([own(d).status().state, idOf(d)], ['stopped', id]);
});

for (const access of ['status', 'HTTP', 'stream', 'pending body'])
  test(`try.deadline: ${access} refuses a wall-clock expiry before the timer`, async (t) => {
    const d = await used(t);
    const id = idOf(d);
    const out = own(d);
    if (access === 'pending body') {
      // The gateway looks up the way before it awaits the request body.
      const way = out.way.bind(out);
      const lookup = t.mock.method(out, 'way', (asked: string) => {
        lookup.mock.restore();
        const found = way(asked);
        assert.ok(found);
        d.setClock(TRY_MS);
        return found;
      });
    } else d.setClock(TRY_MS);
    if (access === 'status') assert.equal((await tryStatus(d.phone)).state, 'removing');
    else if (access === 'stream')
      await refused(d.phone.connect({ path: inTry(d, '/stream', id) }), 'not_found', 'no_try');
    else await refused(d.phone.call('GET', inTry(d, '/snapshot', id)), 'not_found', 'no_try');
    await until('the copy is no longer wanted', () => d.store.readTx(wantedIn) === null);
    await gone(d);
  });

test('try.deadline: the watch notices wall-clock expiry even during a pending disk check', async (t) => {
  const { tries, looks, held } = disk();
  let watching = false;
  const free = (): Promise<number> => (watching ? tries.free() : TRIES.free());
  const d = await used(t, { tries: { ...TRIES, free } });
  watching = true;
  await d.waited(1000);
  assert.equal(looks(), 1);
  try {
    d.setClock(TRY_MS);
    await d.waited(1000);
    assert.equal(d.store.readTx(wantedIn), null, 'watch ended the expired copy');
    assert.equal(looks(), 1);
    await gone(d);
  } finally {
    held.resolve(await TRIES.free());
  }
});

test('try.deadline: a late resume leaves a replacement alone', async (t) => {
  const first = await used(t);
  await first.stop();
  const { tries, held, looks } = disk();
  const resumes = t.mock.method(TryOut.prototype, 'resume').mock;
  const d = await again(t, first, { tries });
  assert.equal(looks(), 1);
  await d.phone.change('DELETE', '/try', { id: idOf(d) });
  await tryIsGone(d);
  const next = await tryOut(d);
  held.resolve(0);
  await resumes.calls[0]?.result;
  assert.deepEqual(await tryStatus(d.phone), next);
  await d.phone.call('GET', inTry(d, '/snapshot', next.id));
});
