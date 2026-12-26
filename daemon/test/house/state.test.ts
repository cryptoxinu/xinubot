import assert from 'node:assert/strict';
import { duplexPair } from 'node:stream';
import { test } from 'node:test';
import { HouseProgram } from '../../src/house/local/program.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { lines } from './support/program.ts';
import type { Ability, Value } from '../../src/house/model.ts';
import { codeIs } from '../support/temp-store.ts';
import { FABRIC, FakeDriver, HUB, dev, fakeHouse, prt } from './support/fake-house.ts';

const lamp = (d: FakeDriver): unknown =>
  d.has(1, { name: 'Big lamp', kind: 'light', told: { power: 'off', level: 40 } });
const valueOf = (
  p: { state: { ability: string; value: unknown; source: string }[] } | undefined,
  a: string,
) => p?.state.find((s) => s.ability === a);

test('house.state: a tap is assumed at once, set when the device confirms, and kept with its four times (rules 17, 19)', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  let answer: (r: 'confirmed') => void = () => undefined;
  h.driver.answers.set(prt(1), () => new Promise((resolve) => (answer = resolve)));
  const tap = h.act(1, 'power', 'on');
  assert.deepEqual(
    [valueOf(h.part(1), 'power')?.value, valueOf(h.part(1), 'power')?.source],
    ['on', 'assumed'],
  );
  await h.clock.advance(100);
  answer('confirmed');
  const [outcome] = await h.house.ended(tap);
  assert.equal(outcome?.result, 'confirmed');
  assert.equal(valueOf(h.part(1), 'power')?.source, 'set');
  const row = h.log_().find((r) => r['cause'] === 'you:dev_1');
  assert.deepEqual([row?.['value_from'], row?.['value_to'], row?.['result']], ['"off"', '"on"', 'confirmed']);
  const [tap_, in_, out, ack] = ['t_tap', 't_in', 't_out', 't_ack'].map((c) => Number(row?.[c]));
  assert.deepEqual(
    [Number(in_) - Number(tap_), Number(out) >= Number(in_), Number(ack) - Number(out)],
    [20, true, 100],
  );
});

test('house.state: a tap that nothing confirms goes back after 3 seconds, and says so (rules 19, 22)', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.driver.answers.set(prt(1), () => new Promise(() => undefined));
  const tap = h.act(1, 'power', 'on');
  await h.clock.advance(2_500);
  assert.equal(valueOf(h.part(1), 'power')?.value, 'on');
  await h.clock.advance(500);
  const outcomes = await h.house.ended(tap);
  assert.deepEqual([outcomes[0]?.result, outcomes[0]?.words], ['no_answer', 'Big lamp did not answer.']);
  assert.deepEqual(
    [valueOf(h.part(1), 'power')?.value, valueOf(h.part(1), 'power')?.source],
    ['off', 'told'],
  );
  assert.equal(h.part(1)?.reach, 'no_answer');
  assert.equal(h.house.answerOf(outcomes).code, 'house_no_answer');
});

test('house.state: a lock that says yes and nothing more is not said to be locked before its own word (HS-17)', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' } }),
  });
  h.driver.answers.set(prt(1), () => Promise.resolve('sent'));
  const first = h.act(1, 'lock', 'locked');
  const now = () => [valueOf(h.part(1), 'lock')?.value, valueOf(h.part(1), 'lock')?.source, h.part(1)?.asked];
  const asked = { ability: 'lock', value: 'locked' };
  await h.clock.advance(1_000);
  assert.deepEqual(now(), ['unlocked', 'told', asked]);
  h.driver.tells(1, 'lock', 'locked');
  assert.equal((await h.house.ended(first))[0]?.result, 'confirmed');
  assert.deepEqual(now(), ['locked', 'set', undefined]);

  h.driver.tells(1, 'lock', 'unlocked');
  await h.clock.advance(10);
  const second = h.act(1, 'lock', 'locked');
  await h.clock.advance(3_000);
  assert.deepEqual(now(), ['unlocked', 'told', asked], 'a motor takes longer than a lamp');
  await h.clock.advance(27_000);
  assert.equal((await h.house.ended(second))[0]?.words, 'The front door did not say that it is locked.');
  assert.equal(h.part(1)?.reach, 'unconfirmed', 'it said yes, and nobody knows whether it did it');
  assert.deepEqual(now(), ['unlocked', 'told', undefined]);
});

test('house.state: what is known of a part is never the answer, one wish twice is one act, and of two the newest counts (rule 18)', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.driver.asked.length = 0;
  // The row says off already. It may be an old one, so the lamp is asked all the same.
  const same = h.act(1, 'power', 'off');
  assert.deepEqual([same.outcomes, same.rows.length], [[], 1]);
  await h.clock.advance(1);
  const twice = h.act(1, 'power', 'off');
  await h.clock.advance(10);
  assert.deepEqual(h.driver.asked, ['act power "off"', 'act power "off"'], 'the first was over by then');
  await Promise.all([h.house.ended(same), h.house.ended(twice)]);

  const ends: ((r: 'confirmed') => void)[] = [];
  h.driver.answers.set(prt(1), () => new Promise((resolve) => void ends.push(resolve)));
  const [on, off] = [h.act(1, 'power', 'on'), h.act(1, 'power', 'off')];
  await h.clock.advance(1);
  assert.deepEqual(h.act(1, 'power', 'off').rows, off.rows, 'the same again, while it is under way');
  await h.clock.advance(10);
  ends[0]?.('confirmed');
  await h.clock.advance(10);
  assert.equal(valueOf(h.part(1), 'power')?.value, 'off');
  assert.equal(valueOf(h.part(1), 'power')?.source, 'assumed');
  ends[1]?.('confirmed');
  await h.clock.advance(10);
  const [first] = await h.house.ended(on);
  assert.equal(first?.result, 'replaced');
  assert.equal((await h.house.ended(off))[0]?.result, 'confirmed');
  assert.deepEqual([valueOf(h.part(1), 'power')?.value, valueOf(h.part(1), 'power')?.source], ['off', 'set']);
});

test('house.state: what needs a signature is refused before anything is sent, by whoever asks (rule 17, R-476)', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'Front door', kind: 'lock', told: { lock: 'locked' } })
        .has(2, { name: 'Garage', kind: 'garage', told: { cover: { position: 0, moving: false } } })
        .has(3, {
          name: 'Alarm',
          kind: 'alarm',
          told: { mode: 'armed' },
          limits: { modes: ['armed', 'disarmed'] },
        }),
  });
  h.driver.asked.length = 0;
  const all = [h.act(1, 'lock', 'unlocked'), h.act(2, 'cover', 100), h.act(3, 'mode', 'disarmed')];
  await h.clock.advance(5_000);
  assert.deepEqual(
    all.map((s) => [s.outcomes[0]?.result, s.outcomes[0]?.words, s.rows.length]),
    [
      ['refused', 'Not built yet: I can show the lock and lock it, not unlock it.', 0],
      ['refused', 'Not built yet: I can show the garage door, not open it.', 0],
      ['refused', 'Not built yet: I can show the alarm, not disarm it.', 0],
    ],
  );
  assert.deepEqual(h.driver.asked, []);
  assert.equal(h.house.answerOf(all[0]?.outcomes ?? []).code, 'house_refused');
});

test('house.state: a turn is an event, and a number is only the present one, live, and now and then in the log (rule 20)', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'Plug', kind: 'plug', told: { power: 'on', energy: { watts: 100 } } })
        .has(2, { name: 'Hall', kind: 'sensor', told: { sensor: { temperature: 210, motion: false } } })
        .has(3, { name: 'Blind', kind: 'blind', told: { cover: { position: 40, moving: false } } }),
  });
  await h.clock.advance(20 * 60_000);
  const events = () =>
    h.store.readTx((r) => r.prepare("SELECT payload FROM events WHERE type = 'house.changed'").all([]))
      .length;
  /** What one word of a device adds: to the log, to the stored events, to what a phone sees at once. */
  const tell = async (n: number, a: Ability, v: Value): Promise<number[]> => {
    const before = [h.log_().length, events(), h.live.count];
    h.driver.tells(n, a, v);
    await h.clock.advance(1);
    return [h.log_().length, events(), h.live.count].map((x, i) => x - (before[i] ?? 0));
  };
  const NOTHING = [0, 0, 0];
  const LIVE = [0, 0, 1];
  const NOTED = [1, 0, 1];
  const TURN = [1, 1, 1];
  assert.deepEqual(await tell(1, 'power', 'on'), NOTHING);
  assert.deepEqual(await tell(1, 'energy', { watts: 101 }), NOTED, 'the first after a long time');
  assert.deepEqual(await tell(1, 'energy', { watts: 103 }), NOTHING, 'noise');
  assert.deepEqual(await tell(1, 'energy', { watts: 140 }), LIVE);
  assert.deepEqual(valueOf(h.part(1), 'energy')?.value, { watts: 140 });
  assert.deepEqual(valueOf(h.live.last.get(prt(1))?.parts[0], 'energy')?.value, { watts: 140 });
  assert.deepEqual(await tell(1, 'power', 'off'), TURN);
  assert.deepEqual(await tell(2, 'sensor', { temperature: 214, motion: false }), NOTED);
  assert.deepEqual(await tell(2, 'sensor', { temperature: 217, motion: false }), LIVE);
  assert.deepEqual(await tell(2, 'sensor', { temperature: 217, motion: true }), TURN);
  assert.deepEqual(await tell(3, 'cover', { position: 30, moving: true }), NOTED);
  assert.deepEqual(await tell(3, 'cover', { position: 10, moving: true }), LIVE);
  assert.deepEqual(await tell(3, 'cover', { position: 0, moving: false }), TURN, 'open or closed');
  await h.clock.advance(15 * 60_000);
  assert.deepEqual(await tell(1, 'energy', { watts: 141 }), NOTED, 'a quarter of an hour later');
  assert.deepEqual(await tell(1, 'power', 'dancing'), NOTHING, 'in no form of the model');
});

test('house.state: a change that nobody here made has the cause "switch", and what an act moves besides has its cause', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.driver.tells(1, 'power', 'on');
  await h.clock.advance(1);
  assert.equal(h.log_().at(-1)?.['cause'], 'switch');
  await h.house.ended(h.act(1, 'power', 'off'));
  h.driver.tells(1, 'level', 0);
  await h.clock.advance(1);
  assert.equal(h.log_().at(-1)?.['cause'], 'you:dev_1');
  // Somebody is at the wall a moment after his tap: that is not his tap.
  h.driver.tells(1, 'power', 'on');
  await h.clock.advance(1);
  assert.deepEqual([h.log_().at(-1)?.['value_to'], h.log_().at(-1)?.['cause']], ['"on"', 'switch']);
  await h.clock.advance(4_000);
  h.driver.tells(1, 'level', 70, 'maker');
  await h.clock.advance(1);
  assert.equal(h.log_().at(-1)?.['cause'], 'maker');
});

test('house.state: a part that cannot tell is read when a screen opens and no more than once a minute (rule 21)', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Old plug', kind: 'plug', told: { power: 'off' }, tells: false }),
  });
  await h.clock.advance(61_000);
  h.driver.asked.length = 0;
  const open = async (): Promise<void> => {
    h.store.readTx((r) => h.house.refresh(r));
    await h.clock.advance(1);
  };
  h.driver.tells(1, 'power', 'on');
  await open();
  assert.deepEqual(h.driver.asked, []);
  await h.clock.advance(61_000);
  h.store.readTx((r) => h.house.refresh(r));
  await open();
  assert.deepEqual(h.driver.asked, ['read']);
  await h.clock.advance(24 * 3_600_000);
  assert.deepEqual(h.driver.asked, ['read'], 'no timer asks a device');
});

test('house.state: a bot is stopped at 30 changes a minute for a part, the owner never', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  const go = (n: number, cause: 'you:dev_1' | 'bot:run_1') =>
    Array.from({ length: n }, (_, i) => h.act(1, 'level', i, cause).outcomes[0]?.result);
  assert.equal(go(31, 'bot:run_1').filter((r) => r === 'refused').length, 1);
  assert.equal(go(40, 'you:dev_1').filter((r) => r === 'refused').length, 0);
  await h.clock.advance(61_000);
  assert.equal(go(1, 'bot:run_1')[0], undefined);
});

test('house.state: an act that a crash cut off is over, and the part is what it was', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.driver.answers.set(prt(1), () => new Promise(() => undefined));
  h.act(1, 'power', 'on');
  const again = h.make();
  h.store.tx((x) => again.acts.recover(x));
  assert.equal(valueOf(h.part(1), 'power')?.value, 'off');
  assert.equal(h.log_().at(-1)?.['result'], 'no_answer');
});

test('house.state: a device that says of itself that it has no parts takes none away, nor what the owner called them', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.store.tx((x) => x.prepare("UPDATE house_parts SET name = 'Reading lamp', name_by = 'owner'").run([]));
  const known = h.driver.parts.get(prt(1));
  h.driver.parts.delete(prt(1));
  h.driver.says(FABRIC);
  await h.clock.advance(10);
  assert.equal(h.part(1)?.name, 'Reading lamp');
  if (known !== undefined) h.driver.parts.set(prt(1), known);
  h.driver.says(FABRIC);
  await h.clock.advance(10);
  assert.equal(h.part(1)?.name, 'Reading lamp');
});

test('house.state: who waits for an act whose part is gone does not wait for ever', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  const tap = h.act(1, 'power', 'on');
  assert.equal((await h.house.ended(tap))[0]?.result, 'confirmed');
  h.store.tx((x) => h.house.forget(x, prt(1).replace('prt', 'dev')));
  assert.equal(h.log_().length, 0);
  // As after a restart: nothing of it is held any more.
  const { acts } = h.make();
  assert.equal(await acts.ended(tap.rows[0]?.id ?? 0), null);
});

test('house.state: an act whose transaction is taken back is never sent', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.driver.asked.length = 0;
  assert.throws(() =>
    h.store.tx((x) => {
      h.house.start(x, [{ part: prt(1), ability: 'power', value: 'on' }], 'you:dev_1');
      throw new Error('no');
    }),
  );
  await h.clock.advance(10);
  assert.deepEqual(h.driver.asked, []);
  assert.throws(() => h.act(9, 'power', 'on'), codeIs('invalid_argument'));
  assert.throws(() => h.act(1, 'cover', 3), codeIs('invalid_argument'));
});

test('house.model: a driver that offers an ability outside the list is refused at registration', (t) => {
  const clock = new FakeClock();
  const driver = Object.assign(new FakeDriver(clock), { abilities: ['power', 'teleport'] });
  const [stream] = duplexPair();
  t.after(() => stream.destroy());
  const signs = { open: () => () => undefined, ask: () => Promise.resolve(), hear: () => () => undefined };
  const make = (d: FakeDriver) => new HouseProgram({ stream, signs, drivers: [d], clock, log: lines() });
  assert.throws(() => make(driver), /not in the list/);
  assert.ok(make(new FakeDriver(clock)));
});

test('house.model: what comes and goes behind a bridge comes and goes here, and what he set himself stays', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'Ceiling', kind: 'light', told: { power: 'on' }, room: 'Kitchen' }, HUB)
        .has(2, { name: 'Kitchen strip', kind: 'light', told: { power: 'off' } }, HUB),
  });
  const [kitchen] = h.view().rooms;
  assert.equal(kitchen?.name, 'Kitchen');
  assert.deepEqual(
    [h.part(1)?.room, h.part(2)?.room],
    [kitchen?.id, kitchen?.id],
    'its own room, or one in its name',
  );
  assert.deepEqual([h.view().links[0]?.name, h.view().links[0]?.devices], ['Hall bridge', 2]);
  h.store.tx((x) => {
    h.house.edits.patchPart(x, prt(1), { name: 'Big lamp', leaveAlone: true, newRoom: 'Hall' });
    h.house.edits.group(x, 'Evening', [prt(1), prt(2)]);
  });
  h.driver.loses(2);
  h.driver.has(3, { name: 'Late one', kind: 'light', told: { power: 'on' } }, HUB);
  h.driver.says(HUB.id);
  await h.clock.advance(1);
  assert.deepEqual(
    h.view().parts.map((p) => p.name),
    ['Big lamp', 'Late one'],
  );
  assert.deepEqual([h.part(1)?.nameBy, h.part(1)?.leaveAlone], ['owner', true]);
  assert.equal(h.view().rooms.find((r) => r.id === h.part(1)?.room)?.name, 'Hall');
  assert.deepEqual(h.view().groups[0]?.members, [{ part: prt(1) }]);
});

test('house.state: the number of a row that is gone is not given again, and the next act waits for its own word', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => {
      lamp(d);
      d.has(2, { name: 'Desk lamp', kind: 'light', told: { power: 'off' } });
    },
  });
  await h.house.ended(h.act(2, 'power', 'on'));
  const gone = h.act(1, 'power', 'on');
  assert.equal((await h.house.ended(gone))[0]?.result, 'confirmed');
  h.store.tx((x) => h.house.forget(x, dev(1)));
  h.driver.answers.set(prt(2), () => new Promise(() => undefined));
  const next = h.act(2, 'power', 'off');
  const [row] = next.rows;
  assert.ok(row !== undefined);
  assert.ok(row.id > (gone.rows[0]?.id ?? Infinity), 'a number of its own');
  await h.clock.advance(1_000);
  assert.equal(h.house.acts.outcomeOf(row.id), null, 'it is still under way');
  await h.clock.advance(2_000);
  assert.deepEqual(
    (await h.house.ended(next)).map((o) => [o.part, o.result]),
    [[prt(2), 'no_answer']],
  );
});
