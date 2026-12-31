import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeIs } from '../support/temp-store.ts';
import { chatHouse } from './support/chat.ts';
import { type FakeDriver, FABRIC, fakeHouse, prt } from './support/fake-house.ts';

// What needs a signature the other way (a lock, a door, an alarm, what heats) is shown as the device itself told it,
// and never as somebody would like it to be.

const NEVER = () => new Promise<never>(() => undefined);
const acts = (d: FakeDriver): string[] => d.asked.filter((a) => a.startsWith('act'));
const light = (name: string, told: object = { power: 'off', level: 80 }) =>
  ({ name, kind: 'light', told }) as const;
const door = (d: FakeDriver): unknown =>
  d.has(1, { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' } });

test('house.guard: a lock that jams says so at once, on the line, the tile, the card and to the bot', async (t) => {
  const h = await chatHouse(t, door);
  h.driver.answers.set(prt(1), () => Promise.resolve('sent'));
  assert.equal(h.says('lock the front door'), true);
  await h.clock.advance(2_000);
  assert.equal(h.last().body.line, 'Locking “Front door” ...');
  assert.deepEqual(h.last().body.parts[0]?.state, { ability: 'lock', value: 'unlocked' });
  assert.match(h.view().line, /Locking “Front door” \.\.\.$/, 'the name that the lock gave itself');
  assert.deepEqual(h.part(1)?.asked, { ability: 'lock', value: 'locked' });
  assert.equal(h.part(1)?.state[0]?.value, 'unlocked', 'its own last word');
  assert.deepEqual(h.live.last.get(prt(1))?.parts[0]?.asked, { ability: 'lock', value: 'locked' });

  h.driver.tells(1, 'lock', 'jammed');
  await h.clock.advance(1);
  assert.match(h.view().line, /“Front door” is jammed\./);
  assert.equal(h.part(1)?.state[0]?.value, 'jammed');
  assert.equal(h.part(1)?.asked, undefined);
  assert.equal(h.last().body.line, '“Front door” is jammed. It did not lock.');
  assert.deepEqual(h.last().body.parts[0]?.state, { ability: 'lock', value: 'jammed' });
  assert.deepEqual(h.live.last.get(prt(1))?.parts[0]?.asked, undefined);
  assert.equal(h.log_().find((r) => r['cause'] === `you:dev_${'0'.repeat(24)}77`)?.['result'], 'failed');
  // It tries once more by itself and gets there: a late word counts.
  await h.clock.advance(5_000);
  h.driver.tells(1, 'lock', 'locked');
  await h.clock.advance(1);
  assert.match(h.view().line, /“Front door” is locked\./);
  assert.equal(h.last().body.line, '“Front door”: locked.');
});

test('house.guard: what a bot is told of a lock is the word of the lock', async (t) => {
  const h = await chatHouse(t, door);
  const lock = { parts: [prt(1)], ability: 'lock', value: 'locked' };
  h.driver.answers.set(prt(1), () => {
    h.clock.setTimer(2_000, () => h.driver.tells(1, 'lock', 'jammed'));
    return Promise.resolve('sent');
  });
  const { json, result } = await h.calls('act', lock, { said: 'lock the front door please, and thanks' });
  assert.deepEqual([result.isError, result.receipt?.level], [undefined, 'submitted'], 'it may have moved');
  const [end] = json['outcomes'] as { result: string; words: string }[];
  assert.deepEqual([end?.result, end?.words], ['failed', '“Front door” is jammed. It did not lock.']);

  // One that says nothing: reading it while it is asked, and what is written of it after.
  h.driver.tells(1, 'lock', 'unlocked');
  await h.clock.advance(1);
  h.driver.answers.set(prt(1), () => Promise.resolve('sent'));
  h.act(1, 'lock', 'locked');
  await h.clock.advance(5_000);
  const read = await h.calls('read', { part: prt(1) });
  const [part] = read.json['parts'] as { state: { lock: { value: string } }; asked: unknown }[];
  assert.deepEqual([part?.state.lock.value, part?.asked], ['unlocked', { ability: 'lock', value: 'locked' }]);
  assert.match(String(read.json['line']), /Locking “Front door”/);
  await h.clock.advance(30_000);
  const why = await h.calls('explain', { part: prt(1) });
  const [last] = why.json['changes'] as Record<string, unknown>[];
  assert.deepEqual([last?.['result'], last?.['asked'], last?.['to']], ['no_answer', 'locked', undefined]);
});

test('house.guard: a lock, a door, an alarm, a valve and a heater that say nothing are never said to be so', async (t) => {
  const open = { position: 100, moving: false };
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' } })
        .has(2, { name: 'Garage door', kind: 'garage', told: { cover: open } })
        .has(3, {
          ...{ name: 'Alarm', kind: 'alarm', told: { mode: 'disarmed' } },
          limits: { modes: ['armed', 'disarmed'] },
        })
        .has(4, { name: 'Water', kind: 'valve', told: { power: 'on' } })
        .has(5, { name: 'Kettle', kind: 'plug', told: { power: 'on' }, limits: { heats: true } }),
  });
  for (let n = 1; n <= 5; n++) h.driver.answers.set(prt(n), () => Promise.resolve('sent'));
  const before = h.view().parts.map((p) => p.state[0]?.value);
  const all = [
    h.act(1, 'lock', 'locked'),
    h.act(2, 'cover', 0),
    h.act(3, 'mode', 'armed'),
    h.act(4, 'power', 'off'),
    h.act(5, 'power', 'off'),
  ];
  await h.clock.advance(1_000);
  assert.deepEqual(
    h.view().parts.map((p) => p.state[0]?.value),
    before,
  );
  const soon = Promise.all(all.map((s) => h.house.ended(s, 1)));
  await h.clock.advance(1);
  assert.deepEqual(
    (await soon).map(([o]) => [o?.result, o?.words]),
    [
      ['sent', 'Locking “Front door” ...'],
      ['sent', 'Closing “Garage door” ...'],
      ['sent', 'Arming “Alarm” ...'],
      ['sent', 'Closing “Water” ...'],
      ['sent', 'Switching off “Kettle” ...'],
    ],
  );
  assert.equal(h.view().counts.on, 2, 'what is asked to go off is on until it says otherwise');
  await h.clock.advance(30_000);
  assert.deepEqual(
    (await Promise.all(all.map((s) => h.house.ended(s)))).map(([o]) => o?.words),
    [
      '“Front door” did not say that it is locked.',
      '“Garage door” did not say that it is closed.',
      '“Alarm” did not say that it is armed.',
      '“Water” did not say that it is closed.',
      '“Kettle” did not say that it is off.',
    ],
  );
  assert.deepEqual(new Set(h.view().parts.map((p) => p.reach)), new Set(['unconfirmed']));
  // After a restart the log says the same.
  const again = h.make();
  assert.deepEqual(
    all.map((s) => again.acts.outcomeOf(s.rows[0]?.id ?? 0)?.words),
    (await Promise.all(all.map((s) => h.house.ended(s)))).map(([o]) => o?.words),
  );
  assert.deepEqual(
    h.view().parts.map((p) => p.state[0]?.value),
    before,
  );
});

test('house.guard: of two things under way the line names the one that is wrong first, and a door that moves gets its time', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' } })
        .has(2, { name: 'Back door', kind: 'lock', told: { lock: 'jammed' } })
        .has(3, { name: 'Garage door', kind: 'garage', told: { cover: { position: 100, moving: false } } }),
  });
  for (let n = 1; n <= 3; n++) h.driver.answers.set(prt(n), () => Promise.resolve('sent'));
  h.act(1, 'lock', 'locked');
  await h.clock.advance(10);
  assert.match(
    h.view().line,
    /^“Back door” is jammed\. “Garage door” is open\. Locking “Front door” \.\.\.$/,
  );
  h.act(3, 'cover', 0);
  for (const position of [70, 30]) {
    await h.clock.advance(20_000);
    h.driver.tells(3, 'cover', { position, moving: true });
    await h.clock.advance(1);
    assert.deepEqual(h.part(3)?.state[0]?.value, { position, moving: true });
    assert.deepEqual(h.part(3)?.asked, { ability: 'cover', value: 0 });
  }
  h.driver.tells(3, 'cover', { position: 0, moving: false });
  await h.clock.advance(1);
  assert.equal(h.part(3)?.asked, undefined);
});

test('house.guard: a vacuum that is stuck ends its act at once', async (t) => {
  const h = await chatHouse(t, (d) =>
    d.has(1, { name: 'Robot', kind: 'vacuum', told: { vacuum: 'cleaning' } }),
  );
  h.driver.answers.set(prt(1), NEVER);
  const sent = h.act(1, 'vacuum', 'docked');
  await h.clock.advance(500);
  h.driver.tells(1, 'vacuum', 'stuck');
  await h.clock.advance(1);
  assert.equal(h.part(1)?.state[0]?.value, 'stuck');
  assert.deepEqual((await h.house.ended(sent))[0]?.words, '“Robot” is stuck.');
});

test('house.guard: a wish for several things is sent to all of them, whatever the rows say', async (t) => {
  const h = await chatHouse(t, (d) => {
    for (const [i, name] of ['Desk lamp', 'Shelf lamp', 'Hall lamp'].entries()) d.has(i + 1, light(name));
    d.has(4, { name: 'Freezer', kind: 'plug', told: { power: 'on' } });
  });
  // Two went dark at the wall unheard and are on again; one is known not to answer.
  h.driver.isNow(3, 'no_answer');
  await h.clock.advance(1);
  assert.equal(h.says('turn off all the lights'), true);
  assert.equal(
    h.last().body.line,
    '“Desk lamp”, “Shelf lamp” and “Hall lamp”: off, sent and not confirmed yet.',
  );
  await h.clock.advance(10);
  assert.equal(acts(h.driver).length, 3);
  assert.equal(h.last().body.line, '“Desk lamp”, “Shelf lamp” and “Hall lamp”: off.');

  // Beside one that is on, the others are asked too. The card speaks of what was to change, and of what is silent.
  h.driver.tells(1, 'power', 'on');
  h.store.tx((x) => h.house.edits.patchPart(x, prt(4), { leaveAlone: true }));
  await h.clock.advance(1);
  h.driver.answers.set(prt(3), NEVER);
  const from = acts(h.driver).length;
  assert.equal(h.says('turn everything off'), true);
  await h.clock.advance(3_100);
  assert.equal(acts(h.driver).length - from, 3);
  assert.equal(
    h.last().body.line,
    '“Desk lamp”: off. “Hall lamp” did not answer. Left as they are: “Freezer”.',
  );
  assert.deepEqual(
    h.last().body.undo?.before.map((b) => [b.part, b.ability, b.value]),
    [
      [prt(1), 'power', 'on'],
      [prt(1), 'level', 80],
    ],
  );
});

test('house.guard: a lamp that is said to run a heater is guarded, and the line says the way back', async (t) => {
  const h = await chatHouse(t, (d) =>
    d
      .has(1, light('Corner', { power: 'off' }))
      .has(2, light('Shelf', { power: 'off' }))
      .has(3, { name: 'Ceiling fan', kind: 'fan', told: { power: 'off' } }),
  );
  const { json } = await h.calls(
    'runs',
    { part: prt(1), runs: 'the space heater' },
    { said: 'it runs the space heater' },
  );
  assert.equal(h.part(1)?.class, 'guarded');
  assert.match(String(json['tell']), /goes on only with your signature/);
  assert.match(String(json['tell']), /does not heat/);
  // A lamp may be anything harmless, or a thing nobody knows: only what surely heats counts here.
  await h.calls('runs', { part: prt(2), runs: 'the big thing' }, { said: 'it runs the big thing' });
  assert.equal(h.part(2)?.class, 'open');
  await h.calls('runs', { part: prt(3), runs: 'a fan heater' }, { said: 'that is a fan heater' });
  assert.equal(h.part(3)?.class, 'guarded');
  assert.equal(h.says('turn everything on'), true);
  await h.clock.advance(10);
  assert.deepEqual([h.part(1)?.state[0]?.value, h.part(2)?.state[0]?.value], ['off', 'on']);

  // Only his signature leads back, for the thing whose name he read; saying it again guards it again.
  assert.throws(
    () => h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { heats: false })),
    codeIs('house_refused'),
  );
  const back = (part: string, name: string) => h.store.tx((x) => h.house.edits.doesNotHeat(x, part, name));
  assert.throws(() => back(prt(1), 'Shelf'), codeIs('conflict'));
  assert.throws(() => back(prt(9), 'Corner'), codeIs('not_found'));
  back(prt(1), 'Corner');
  assert.deepEqual([h.part(1)?.class, h.part(1)?.runs, h.part(1)?.limits], ['open', undefined, {}]);
  // The device is told of anew, and it stays so.
  h.driver.says(FABRIC);
  await h.clock.advance(1);
  assert.equal(h.part(1)?.class, 'open');
  h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { runs: 'kettle' }));
  assert.equal(h.part(1)?.class, 'guarded');
});
