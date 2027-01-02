import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeIs } from '../support/temp-store.ts';
import { SCENE, chatHouse } from './support/chat.ts';
import { type FakeDriver, THERE, prt } from './support/fake-house.ts';

const lamps =
  (...names: string[]) =>
  (d: FakeDriver): void =>
    names.forEach((name, i) => d.has(i + 1, { name, kind: 'light', told: { power: 'off', level: 40 } }));
/** What a plug runs nobody knows, so many of them at once are listed first. */
const ninePlugs = (d: FakeDriver): void =>
  [...'abcdefghi'].forEach((x, i) =>
    d.has(i + 1, { name: `Plug ${x}`, kind: 'plug', told: { power: 'off' } }),
  );
const some = (d: FakeDriver): void => {
  d.has(1, { name: 'Kitchen lamp', kind: 'light', told: { power: 'on' }, room: 'Kitchen' })
    .has(2, { name: 'Desk lamp', kind: 'light', told: { power: 'on' }, room: 'Study' })
    .has(3, { name: 'Freezer', kind: 'plug', told: { power: 'on' }, room: 'Kitchen' })
    .has(4, { name: 'Front door', kind: 'lock', told: { lock: 'locked' }, room: 'Hall' });
};
const acts = (d: FakeDriver): string[] => d.asked.filter((a) => a.startsWith('act'));

test('house.talk: a plain sentence is carried out by code, and its card says what came of it (rule 26)', async (t) => {
  const h = await chatHouse(t, some);
  assert.equal(h.says('turn off the kitchen lamp'), true);
  assert.equal(h.last().body.line, '“Kitchen lamp”: off, sent and not confirmed yet.');
  await h.clock.advance(10);
  const { body, labels } = h.last();
  assert.equal(h.cards().length, 1);
  assert.equal(body.line, '“Kitchen lamp”: off.');
  assert.deepEqual(body.parts[0]?.state, { ability: 'power', value: 'off' });
  assert.deepEqual(body.undo?.before, [{ part: prt(1), ability: 'power', value: 'on' }]);
  // The device gave the name itself, so the card is text from outside (rule 8).
  assert.deepEqual([labels.private, labels.untrusted, labels.spaces], [true, true, ['personal']]);
  assert.deepEqual(acts(h.driver), ['act power "off"']);
});

test('house.talk: talk about the house, a question and a wish with a condition go to the model', async (t) => {
  const h = await chatHouse(t, some);
  for (const words of [
    'is the kitchen lamp on?',
    'turn off the kitchen lamp when I leave',
    'the kitchen lamp is ugly',
  ])
    assert.equal(h.says(words), false, words);
  assert.deepEqual([h.cards(), acts(h.driver)], [[], []]);
});

test('house.talk: "everything off" leaves what must not go off, and names it (rule 25)', async (t) => {
  const h = await chatHouse(t, some);
  h.store.tx((x) => h.house.edits.patchPart(x, prt(3), { leaveAlone: true }));
  assert.equal(h.says('turn everything off'), true);
  await h.clock.advance(10);
  assert.match(h.last().body.line, /^“Kitchen lamp” and “Desk lamp”: off\. Left as they are: .*“Freezer”/);
  assert.deepEqual([h.part(3)?.state[0]?.value, h.part(4)?.state[0]?.value], ['on', 'locked']);
});

test('house.talk: more than eight are listed first, and "Do it" does them (rule 24)', async (t) => {
  const h = await chatHouse(t, ninePlugs);
  assert.equal(h.says('turn on all the plugs'), true);
  await h.clock.advance(10);
  const { id, body } = h.last();
  assert.deepEqual(
    [body.line, body.ask?.kind, body.ask?.parts.length, body.parts.length, body.more],
    ['Turn on 9 plugs?', 'do', 9, 6, 3],
  );
  assert.deepEqual(acts(h.driver), []);
  h.taps(id, { action: 'do' });
  await h.clock.advance(10);
  assert.equal(acts(h.driver).length, 9);
  assert.deepEqual([h.last().body.line, h.last().body.ask], ['9 plugs: on.', undefined]);
});

test('house.talk: of lights there are never too many, for one tap sets them back (R-709)', async (t) => {
  const h = await chatHouse(t, lamps(...Array.from({ length: 9 }, (_, i) => `Lamp ${'abcdefghi'[i]}`)));
  assert.equal(h.says('turn on all the lights'), true);
  await h.clock.advance(10);
  assert.equal(acts(h.driver).length, 9);
  const { body } = h.last();
  const back = new Set(body.undo?.before.map((b) => b.part));
  assert.deepEqual([body.line, body.ask, back.size], ['9 lights: on.', undefined, 9]);
});

test('house.talk: "No" does nothing, and with "Run everything" nothing is asked', async (t) => {
  const h = await chatHouse(t, ninePlugs);
  h.says('turn on all the plugs');
  h.taps(h.last().id, { action: 'no' });
  await h.clock.advance(10);
  assert.deepEqual([h.last().body.line, acts(h.driver).length], ['Nothing was done.', 0]);
  h.runsEverything();
  h.says('turn on all the plugs');
  await h.clock.advance(10);
  assert.equal(acts(h.driver).length, 9);
});

test('house.talk: two things of one name are asked about once, and the same words never ask again (rule 27)', async (t) => {
  const h = await chatHouse(t, (d) =>
    d
      .has(1, { name: 'Lamp', kind: 'light', told: { power: 'off' }, room: 'Hall' })
      .has(2, { name: 'Lamp', kind: 'light', told: { power: 'off' }, room: 'Study' }),
  );
  assert.equal(h.says('turn on the lamp'), true);
  const { id, body } = h.last();
  assert.deepEqual([body.line, body.ask?.kind, body.ask?.parts], ['Which one?', 'which', [prt(1), prt(2)]]);
  assert.throws(() => h.taps(id, { action: 'pick', part: prt(7) }), codeIs('invalid_argument'));
  h.taps(id, { action: 'pick', part: prt(2) });
  await h.clock.advance(10);
  assert.deepEqual([h.part(1)?.state[0]?.value, h.part(2)?.state[0]?.value], ['off', 'on']);
  assert.equal(h.says('turn off the lamp'), true);
  await h.clock.advance(10);
  assert.deepEqual([h.last().body.ask, h.part(2)?.state[0]?.value], [undefined, 'off']);
});

test('house.talk: "Undo" sets back what changed for ten minutes, and nothing that needs a signature (rule 28)', async (t) => {
  const h = await chatHouse(t, some);
  h.says('turn everything off');
  await h.clock.advance(10);
  h.taps(h.last().id, { action: 'undo' });
  assert.equal(h.last().body.line, 'Setting it back.');
  await h.clock.advance(10);
  assert.deepEqual([h.last().body.line, h.last().body.undo], ['Set back as it was.', undefined]);
  assert.deepEqual([h.part(1)?.state[0]?.value, h.part(2)?.state[0]?.value], ['on', 'on']);

  h.says('turn off the desk lamp');
  await h.clock.advance(10 * 60_000);
  assert.throws(() => h.taps(h.last().id, { action: 'undo' }), codeIs('conflict'));

  // What stood open is locked, and "Undo" does not open it.
  h.driver.tells(4, 'lock', 'unlocked');
  h.says('lock the front door');
  await h.clock.advance(10);
  const before = acts(h.driver).length;
  h.taps(h.last().id, { action: 'undo' });
  await h.clock.advance(10);
  assert.deepEqual([acts(h.driver).length, h.part(4)?.state[0]?.value], [before, 'locked']);
});

test('house.talk: a scene is run by its name, and what is silent is named', async (t) => {
  const h = await chatHouse(t, some);
  h.scene('Movie night', [
    { part: prt(1), set: [{ ability: 'power', value: 'off' }] },
    { part: prt(2), set: [{ ability: 'power', value: 'off' }] },
  ]);
  h.driver.answers.set(prt(2), () => Promise.resolve('no_answer'));
  assert.equal(h.says('movie night'), true);
  assert.equal(h.last().body.line, 'Movie night: sent and not confirmed yet.');
  await h.clock.advance(10);
  assert.equal(h.last().body.line, 'Movie night: done. “Desk lamp” did not answer.');
  assert.deepEqual(
    h.last().body.undo?.before.map((b) => b.part),
    [prt(1)],
  );
  assert.ok(SCENE.length > 0);

  // A scene is done whole. What he wants left alone may be in it, so code does none of it.
  const before = acts(h.driver).length;
  for (const words of [
    'leave the desk lamp alone and run movie night',
    'run movie night and leave the desk lamp alone',
    'turn on the kitchen lamp, leave the desk lamp alone and run movie night',
  ])
    assert.equal(h.says(words), false, words);
  await h.clock.advance(10);
  assert.equal(acts(h.driver).length, before);
});

test('house.talk: a scene supersedes off but keeps compatible lamp settings and a separate lock', async (t) => {
  const h = await chatHouse(t, some, (d) => {
    d.has(
      11,
      {
        name: 'Porch lamp',
        kind: 'light',
        told: { power: 'on', level: 20, white: 3200, colour: { hue: 50, saturation: 50 } },
      },
      THERE,
    );
    d.has(12, { name: 'Lake door', kind: 'lock', told: { lock: 'unlocked' } }, THERE);
  });
  h.scene('Dinner', [
    {
      part: prt(11),
      set: [
        { ability: 'level', value: 60 },
        { ability: 'white', value: 3000 },
      ],
    },
  ]);
  h.lakeHost.moves(null);
  await h.clock.advance(100);
  h.act(12, 'lock', 'locked');
  h.act(11, 'power', 'off');
  h.store.tx((x) => h.house.start(x, h.house.targetsOf(x, SCENE), 'you:dev_1'));
  const pending = () =>
    h.store.readTx((r) =>
      r
        .prepare('SELECT ability FROM house_waiting ORDER BY id')
        .all([])
        .map((row) => row['ability']),
    );
  assert.deepEqual(pending(), ['lock', 'level', 'white']);
  h.act(11, 'colour', { hue: 120, saturation: 60 });
  assert.deepEqual(pending(), ['lock', 'level', 'colour']);
  h.act(11, 'power', 'off');
  assert.deepEqual(pending(), ['lock', 'power']);
});

test('house.talk: away from home the card says where the server is, and nothing is kept for later (rule 3)', async (t) => {
  const h = await chatHouse(t, some);
  h.host.moves('elsewhere');
  await h.clock.advance(10);
  assert.equal(h.says('turn off the kitchen lamp'), true);
  assert.equal(h.last().body.line, 'The server is not at home.');
  h.host.moves('home');
  await h.clock.advance(6_000);
  assert.deepEqual(acts(h.driver), []);
});
