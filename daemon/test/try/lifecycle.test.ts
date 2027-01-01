import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Need, Piece } from '../../src/engine/types.ts';
import { TryChild } from '../../src/try/child.ts';
import { Door } from '../../src/try/door.ts';
import { TRY_MS } from '../../src/try/folder.ts';
import type { TryOut } from '../../src/try/out.ts';
import { wantedIn } from '../../src/try/wanted.ts';
import { until } from '../support/model-lab.ts';
import { TRIES, copyOf, inTry, refused, tryIsGone, tryOut, tryStatus } from '../support/try-out.ts';
import { deleted, gone, noteOf, rests, stoppedCopy, used } from '../support/try-used.ts';

/* The end of a copy whose child has stopped or is being started again, each through the whole daemon. */

const GB = 1024 ** 3;

for (const why of ['short', 'fell'])
  test(`try.lifecycle: the seven days still end on time after the child stopped (${why})`, async (t) => {
    const d = await used(t);
    const own = d.host.port('tryOut') as TryOut;
    const { id } = noteOf(d);
    // The hourly job is not due at the deadline.
    t.mock.method(own, 'tidy', () => Promise.resolve());
    if (why === 'short') await stoppedCopy(d, id);
    else {
      execFileSync('pkill', ['-KILL', '-f', `data .*${copyOf(d.root)}`]);
      await until('the child fell', () => own.status().fault === 'fell');
    }
    await d.waited(TRY_MS);
    assert.notEqual(own.status().state, 'stopped');
    await gone(d);
    await refused(d.phone.change('POST', '/try', { id, model: false }), 'not_found', 'no_try');
  });

test('try.lifecycle: a restart cannot run an expired copy before its timer fires', async (t) => {
  const d = await used(t);
  const { id } = noteOf(d);
  await stoppedCopy(d, id);
  const starts = t.mock.method(TryChild.prototype, 'isUp').mock;
  d.setClock(TRY_MS);
  await refused(d.phone.change('POST', '/try', { id, model: false }), 'not_found', 'no_try');
  assert.equal(starts.callCount(), 0);
});

for (const wait of ['memory', 'door'])
  for (const end of ['delete', 'purge', 'expiry'])
    test(`try.lifecycle: ${end} while waiting for the ${wait} prevents launch`, async (t) => {
      const d = await used(t);
      const { id } = noteOf(d);
      await stoppedCopy(d, id);
      const own = d.host.port('tryOut') as TryOut;
      const held = Promise.withResolvers<void>();
      let waiting = false;
      const hold = async (at: string): Promise<void> => {
        if (wait !== at) return;
        waiting = true;
        await held.promise;
      };
      const pieces = d.host.port('bigPieces');
      const take = pieces.take.bind(pieces);
      let returned = 0;
      t.mock.method(pieces, 'take', async (piece: Piece, need: Need) => {
        const release = await take(piece, need);
        if (piece !== 'try') return release;
        await hold('memory');
        return () => {
          returned += 1;
          release();
        };
      });
      const listens = t.mock.method(Door.prototype, 'listen', async function (this: Door) {
        listens.mock.restore();
        await this.listen();
        await hold('door');
      });
      const closes = t.mock.method(Door.prototype, 'close').mock;
      const starts = t.mock.method(TryChild.prototype, 'isUp').mock;
      let removal: Promise<JsonObject> | undefined;
      try {
        await d.phone.change('POST', '/try', { id, model: false });
        await until('the restart is waiting', () => waiting);
        if (end === 'delete') {
          removal = deleted(d, { id });
          await until('delete has begun', () => own.status().state === 'removing');
        } else if (end === 'purge') await own.purged();
        else {
          assert.equal((await tryStatus(d.phone)).state, 'making');
          d.setClock(TRY_MS);
          assert.equal((await tryStatus(d.phone)).state, 'removing', 'expiry during restart');
          assert.equal(d.store.readTx(wantedIn), null);
        }
      } finally {
        held.resolve();
      }
      await removal;
      const now = await rests(d);
      assert.equal(starts.callCount(), 0, 'no child started');
      assert.equal(listens.mock.callCount(), wait === 'memory' ? 0 : 1);
      assert.equal(closes.callCount(), 1);
      assert.equal(returned, 1);
      assert.equal(now.state, 'none');
      await gone(d);
    });

for (const look of ['tidy', 'watch'])
  test(`try.lifecycle: a late disk result from ${look} leaves the replacement running`, async (t) => {
    const held = Promise.withResolvers<number>();
    let delay = false;
    const free = (): Promise<number> => {
      if (!delay) return TRIES.free();
      delay = false;
      return held.promise;
    };
    const d = await used(t, { tries: { ...TRIES, free } });
    const own = d.host.port('tryOut') as TryOut;
    const { id } = noteOf(d);
    delay = true;
    const checked = look === 'tidy' ? own.tidy() : d.waited(1000);
    if (look === 'watch') await checked;
    assert.equal(delay, false);
    await deleted(d, { id });
    await tryIsGone(d);
    const next = await tryOut(d);
    held.resolve(GB);
    await checked;
    const now = await tryStatus(d.phone);
    assert.deepEqual([now.id, now.state, now.fault], [next.id, 'on', undefined]);
    await d.phone.call('GET', inTry(d, '/snapshot', next.id));
  });
