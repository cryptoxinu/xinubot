import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { mayBegin } from '../../src/engine/background.ts';
import { XinuError } from '../../src/errors.ts';
import type { Parts } from '../../src/gateway/parts.ts';
import { mountSystem } from '../../src/gateway/routes/system.ts';
import type { CallContext } from '../../src/ports.ts';
import { Mutations } from '../../src/routes.ts';
import { type EngineTest, atWork, engineStart, rest } from '../support/engine-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { DEVICE, codeIs } from '../support/temp-store.ts';

const CALLER: CallContext = { deviceId: DEVICE, kind: 'phone', epoch: 1 };

interface HeldPause {
  x: EngineTest;
  /** What a phone sends, with the real route. */
  press: (route: 'POST /pause' | 'POST /resume', id: string) => ReturnType<Mutations['answer']>;
  /** From here on the disk takes nothing, until what comes back is called. */
  fill: () => () => void;
  written: () => unknown;
}

async function start(t: TestContext): Promise<HeldPause> {
  const gateway = fakeModule('gateway', { wire: (h) => mountSystem({ host: () => h } as unknown as Parts) });
  const x = await engineStart(t, { more: [{ module: gateway, whenPaused: true }] });
  return {
    x,
    press: (route, clientOpId) =>
      new Mutations({ store: x.store, clock: x.clock, need: (m) => x.daemon.need(m) }).answer(
        { deviceId: DEVICE, clientOpId, route, bodyDigest: 'd' },
        {},
        CALLER,
      ),
    fill() {
      const { store } = x;
      const before = { tx: store.tx.bind(store), runOp: store.runOp.bind(store) };
      const full = (): never => {
        throw new XinuError('disk_low', 'the disk is full');
      };
      Object.assign(store, { tx: full, runOp: full });
      return () => void Object.assign(store, before);
    },
    written: () =>
      x.store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key = 'paused'").get()?.['value'] ?? '0'),
  };
}

/** Lets the two seconds of a pause go by, and longer. */
async function answered<T>(x: EngineTest, asked: Promise<T>): Promise<T> {
  await rest();
  await x.clock.advance(3000);
  return asked;
}

test('pause.full_disk: it stands at once, stops who is at work, and is written when there is room', async (t) => {
  const { x, press, fill, written } = await start(t);
  const w = await atWork(x);
  writeFileSync(x.dir.spare, 'room');
  const mend = fill();
  const answer = await answered(x, press('POST /pause', 'one'));
  assert.deepEqual([answer.status, answer.response], [200, { paused: true }]);
  assert.deepEqual([x.e.barrier, x.e.pauseSwitch.isHeld, w.ctx.signal.aborted], [true, true, true]);
  assert.deepEqual([existsSync(x.dir.startPaused), existsSync(x.dir.spare)], [true, false]);
  // The barrier follows what the store says every few seconds, and the store says nothing of this pause.
  await x.clock.advance(60_000);
  assert.deepEqual([x.e.barrier, written()], [true, '0']);
  mend();
  await x.clock.advance(60_000);
  await rest();
  assert.deepEqual([x.e.barrier, x.e.pauseSwitch.isHeld, written()], [true, false, '1']);
  assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).stateReason], ['cancelled', 'pause']);
  assert.equal(x.events('system.paused').length, 1);
  assert.equal(existsSync(x.dir.startPaused), false);
});

test('pause.full_disk: nothing begins while it is held, and a resume of the owner ends it', async (t) => {
  const { x, press, fill, written } = await start(t);
  const mend = fill();
  await answered(x, press('POST /pause', 'one'));
  // The other way nothing is held: what cannot be written has not happened.
  await assert.rejects(press('POST /resume', 'two'), codeIs('disk_low'));
  assert.equal(x.e.barrier, true);
  mend();
  const run = x.say(x.thread(), 'Are you there?');
  await rest();
  assert.equal(x.run(run).state, 'queued');
  assert.deepEqual([mayBegin(x.e.h, 'desk-ready'), mayBegin(x.e.h, 'retention')], [false, true]);
  await answered(x, press('POST /resume', 'three'));
  assert.deepEqual([x.e.barrier, x.e.pauseSwitch.isHeld, written()], [false, false, '0']);
  assert.equal(existsSync(x.dir.startPaused), false);
  assert.equal(x.run(run).state, 'succeeded');
  assert.equal(mayBegin(x.e.h, 'desk-ready'), true);
  await x.clock.advance(60_000);
  assert.deepEqual([x.e.barrier, written()], [false, '0'], 'the pause that was held does not come back');
});

test('pause.full_disk: a daemon that ended before it was written starts paused', async (t) => {
  const { x, press, fill, written } = await start(t);
  const mend = fill();
  await answered(x, press('POST /pause', 'one'));
  mend();
  await x.crash();
  assert.deepEqual([x.e.barrier, written(), existsSync(x.dir.startPaused)], [true, '1', false]);
});

test('pause.full_disk: the pause of an update does not end the one that is held', async (t) => {
  const { x, press, fill } = await start(t);
  const mend = fill();
  await answered(x, press('POST /pause', 'one'));
  mend();
  x.tx((tx) => x.e.pauseSwitch.write(tx, true, 'update'));
  assert.equal(x.e.pauseSwitch.isHeld, true);
  await x.clock.advance(60_000);
  assert.deepEqual([x.e.barrier, x.e.pauseSwitch.isHeld], [true, false]);
});
