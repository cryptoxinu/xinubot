import assert from 'node:assert/strict';
import type { AlarmView, AlarmsAnswer, JsonObject } from '@xinu/proto';
import { AlarmPhone } from '../../support/alarm-phone.ts';
import { automationApp } from '../../support/automation-app.ts';
import type { Part, World } from '../part.ts';

const TEXT = 'Catch the ferry';
const KIND = 'flights';
/** So often the phone wakes before an alarm that it was not told to set counts as lost. */
const WAKES = 5;

/** What the phone knows by itself, whatever becomes of the Mac: its numbers, and the one alarm that its system has. */
interface Left {
  n: number;
  known: number;
  firingId: string;
  command: number;
  rev: string;
  at: number;
}
const leftBy = (a: AlarmPhone): JsonObject => {
  const [[firingId, { command, rev, at }] = assert.fail('no alarm stands on the phone')] = a.system;
  return { n: a.n, known: a.known, firingId, command, rev, at };
};
/** The same phone again, with what it knew. */
function phoneWith({ d }: World, { n, known, firingId, command, rev, at }: Left): AlarmPhone {
  const a = new AlarmPhone(d.phone, () => d.host.clock.now());
  const one = { command, rev, at, state: 'set' as const };
  Object.assign(a, { n, known });
  a.record.set(firingId, one);
  a.system.set(firingId, one);
  return a;
}
const view = async ({ d }: World): Promise<AlarmsAnswer> =>
  (await d.phone.call('GET', '/alarms')) as unknown as AlarmsAnswer;

/** The phone does what it is told until its one alarm is the one that the Mac speaks of. It says nothing of other reminders. */
async function settles(w: World, a: AlarmPhone): Promise<AlarmView> {
  for (let i = 0; i < WAKES; i++) {
    await a.wakes('swapped');
    await a.tell();
    const { alarms: all } = await view(w);
    const [one] = all;
    if (all.length === 1 && one?.state === 'set') {
      assert.deepEqual([...a.system.keys()], [one.firingId], 'the phone has another alarm too');
      assert.equal(a.system.get(one.firingId)?.at, one.at, 'it rings at another time');
      return one;
    }
  }
  return assert.fail(`no alarm is set: ${JSON.stringify(await view(w))}`);
}
const only = async ({ d }: World): Promise<string> =>
  (await automationApp(d.phone).upcoming()).find((f) => f.text === TEXT)?.slug ??
  assert.fail('the reminder is gone');

/** A reminder that the phone of the owner sounds as a real alarm, and what they want of alarms (R-641). */
export const alarms: Part = {
  ...{ name: 'alarms', letter: 'e' },
  async put(w) {
    const { d } = w;
    await automationApp(d.phone).remind({ text: TEXT, at: '2d', alarm: true });
    await d.phone.change('POST', '/alarms', { kinds: [KIND] });
    const a = new AlarmPhone(d.phone, () => d.host.clock.now());
    await settles(w, a);
    return leftBy(a);
  },
  /** It stands on the phone and is asked for no second time. Then the owner puts it off, and the old one goes. */
  async tries(w, found) {
    const left = found as unknown as Left;
    const a = phoneWith(w, left);
    const { set, clear } = await a.tell();
    assert.deepEqual([set, clear], [[], []], 'the phone has to do something again');
    const { on, phone, kinds, alarms: all } = await view(w);
    assert.deepEqual([on, phone, kinds], [true, w.d.phone.id, [KIND]], 'the owner wants something else');
    assert.deepEqual(
      all.map((x) => [x.firingId, x.text, x.state]),
      [[left.firingId, TEXT, 'set']],
    );
    await automationApp(w.d.phone).reminder(await only(w), { state: 'edit', at: '3d' });
    assert.ok((await settles(w, a)).at > left.at, 'it was not put off');
  },
  /** In the later build it is put off, so the phone has higher numbers than the older data knows. */
  async between(w, found) {
    const a = phoneWith(w, found as unknown as Left);
    await automationApp(w.d.phone).reminder(await only(w), { state: 'edit', at: '3d' });
    await settles(w, a);
    return leftBy(a);
  },
  /** The reminder is the older one, and the phone takes the order for it as a new one. */
  async returns(w, found) {
    const left = found as unknown as Left;
    const last = (found['between'] ?? found) as unknown as Left;
    const a = phoneWith(w, last);
    const { firingId, at } = await settles(w, a);
    assert.deepEqual([firingId, at], [left.firingId, left.at], 'it is not the reminder of the older data');
    if (last !== left)
      assert.ok((a.record.get(firingId)?.command ?? 0) > last.known, 'an old number was used again');
  },
};
