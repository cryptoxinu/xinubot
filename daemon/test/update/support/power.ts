import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ReleaseEntry } from '@xinu/proto';
import { asidesIn } from '../../../src/update/aside.ts';
import { UPDATE_STEPS } from '../../../src/update/journal.ts';
import { inLanes } from '../../support/fault-harness.ts';
import { GONE } from '../../support/on-end.ts';
import { Refused } from '../../support/scripted-client.ts';
import { tempRoot } from '../../support/temp-store.ts';
import { Shelf, UpdateMac } from '../../support/update-lab.ts';

const LANES = 2;
const PAUSED = "SELECT value FROM meta WHERE key = 'paused'";
export const THREADS = 'SELECT count(*) FROM threads';
export const both = (steps: readonly string[]): string[] =>
  steps.flatMap((s) => [`before_update_${s}`, `after_update_${s}`]);

/** One Mac, and a copy of it for every case. */
export async function cases(
  t: TestContext,
  from: UpdateMac,
  points: readonly string[],
  one: (mac: UpdateMac, point: string) => Promise<void>,
): Promise<void> {
  const folder = join(dirname(tempRoot(t)), 'cases');
  await inLanes(LANES, points, async (point) => {
    const to = join(folder, point);
    mkdirSync(to, { recursive: true });
    const mac = from.copy(to);
    try {
      await one(mac, point);
    } catch (e) {
      throw new Error(point, { cause: e });
    } finally {
      mac.daemon.child.kill('SIGKILL');
      await mac.daemon.ended;
      rmSync(to, GONE);
    }
  });
}
const killed = async (mac: UpdateMac, point: string): Promise<void> => {
  const { signal } = await mac.over();
  assert.equal(
    signal,
    'SIGKILL',
    `it was not stopped at ${point}: ${mac.daemon.lines().slice(-4).join('\n')}`,
  );
};

/**
 * The steps of an update, in two files that run at the same time. After a stop in the first ones the update is signed and
 * done once more, so those take longer.
 */
const FIRST = 4;
export const [EARLY, LATE] = [UPDATE_STEPS.slice(0, FIRST), UPDATE_STEPS.slice(FIRST)];

/** Stopped before and after each of these steps, an update ends with the build before or with the new one, and with all data. */
export async function stopsOnTheWay(t: TestContext, steps: readonly string[]): Promise<void> {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await mac.up();
  await mac.pair();
  const { entry } = shelf.put('1.1.0');
  await mac.offered('1.1.0');
  await mac.down();
  const threads = mac.rows(THREADS);
  await cases(t, mac, both(steps), async (m, point) => {
    const inNew = point.endsWith('_settled') || point.endsWith('_tried');
    await m.up(inNew ? {} : { XINU_FAULT: `${point}:1` });
    await m.sign(entry);
    if (!inNew) await killed(m, point);
    await m.hostGoesOn(inNew ? { XINU_FAULT: `${point}:1` } : {});
    // Xinu Host has called it good already, and starts it once more. One that falls in its trial it starts by itself.
    if (point.endsWith('_settled')) {
      await killed(m, point);
      await m.hostGoesOn();
    }
    const placed = inNew || point === 'after_update_asked';
    const s = await m.rests('good', 'refused');
    assert.deepEqual([s.state?.state, s.current.version], placed ? ['good', '1.1.0'] : ['refused', '1.0.0']);
    await m.settled();
    // What was not finished can be signed again at once.
    if (!placed) {
      await m.sign(entry);
      await m.hostGoesOn();
      await m.rests('good');
      await m.settled();
    }
    await m.phone.snapshot();
    await m.down();
    assert.deepEqual([m.rows(PAUSED), m.rows(THREADS)], [['0'], threads]);
    assert.deepEqual(m.left(), ['previous/snapshot', 'update/kept.json']);
  });
}

/** Here Xinu Host had not agreed yet, or nothing says that it had. Anywhere else one signature is enough. */
const NOT_TAKEN = ['before_update_back_asked', 'after_update_back_asked', 'before_update_back_agreed'];
/** Until the way back is through, with a second signature where the first one had not been taken. */
export async function wayBack(
  mac: UpdateMac,
  point: string,
  p: { version: string; dataFrom?: number },
): Promise<void> {
  await mac.up({ XINU_FAULT: `${point}:1` });
  // Of the return itself the next start tells, not this one.
  await mac.goBack(p).catch((e: unknown) => {
    // The process may end before its answer is out. A no is something else.
    if (e instanceof Refused) throw e;
  });
  if (point.endsWith('_returned')) {
    await mac.hostGoesOn({ XINU_FAULT: `${point}:1` }).catch(() => undefined);
  }
  await killed(mac, point);
  await mac.hostGoesOn();
  mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  if ((await mac.status()).state?.state !== 'went_back') {
    assert.ok(NOT_TAKEN.includes(point), 'the owner has to sign twice');
    await mac.settledBack();
    await mac.goBack(p);
    await mac.hostGoesOn();
    mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  }
  const s = await mac.rests('went_back');
  assert.equal(s.current.version, '1.0.0');
  await mac.phone.snapshot();
  await mac.down();
  // The newer data lies aside once, and whole, wherever it was stopped.
  const left = p.dataFrom === undefined ? [] : ['previous/aside'];
  assert.deepEqual([mac.rows(PAUSED), mac.left()], [['1'], left]);
  assert.equal(asidesIn(mac.root).length, left.length);
}

export const signUp = async (mac: UpdateMac, shelf: Shelf, version: string): Promise<ReleaseEntry> => {
  await mac.up();
  await mac.pair();
  const { entry } = shelf.put(version);
  await mac.offered(version);
  await mac.sign(entry);
  await mac.hostGoesOn();
  return entry;
};
