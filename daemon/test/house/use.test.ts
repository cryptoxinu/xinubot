import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatHouse } from './support/chat.ts';
import { type FakeDriver, dev, fakeHouse, prt } from './support/fake-house.ts';

// What the owner does every day: the things that he uses most are at hand, and "Undo" says where it goes when the
// value it goes back to is an old one.

const DAY = 86_400_000;
const lamp = (name: string, tells = true) =>
  ({ name, kind: 'light', told: { power: 'off', level: 40 }, tells }) as const;
const three = (d: FakeDriver): FakeDriver => d.has(1, lamp('Hall')).has(2, lamp('Desk')).has(3, lamp('Bed'));

test('house.use: the things he used most in 14 days come first, from the next day on', async (t) => {
  const h = await fakeHouse(t, { has: three });
  const often = (): string[] | undefined => h.view().often;
  const uses = async (n: number, times: number, by?: `bot:${string}`): Promise<void> => {
    for (let i = 0; i < times; i++) {
      h.act(n, 'power', i % 2 === 0 ? 'on' : 'off', by);
      await h.clock.advance(11 * 60_000);
    }
  };
  assert.equal(often(), undefined);
  await uses(2, 1);
  await uses(3, 2);
  // What a bot does is no use of his, and neither is what the switch on the wall says.
  await uses(1, 5, 'bot:run_1');
  h.driver.tells(1, 'power', 'on');
  // One evening with the brightness of one lamp is one use.
  for (const level of [10, 20, 30, 50]) h.act(2, 'level', level);
  await h.clock.advance(1_000);
  assert.equal(often(), undefined, 'nothing moves under his thumb during the day');
  await h.clock.advance(DAY);
  // Twice each, and the desk last.
  assert.deepEqual(often(), [prt(2), prt(3)]);

  await uses(3, 3);
  await h.clock.advance(DAY);
  assert.deepEqual(often(), [prt(3), prt(2)]);
  // After two weeks without a touch nothing is left of it.
  await h.clock.advance(15 * DAY);
  assert.equal(often(), undefined);
});

test('house.use: a thing that is gone is not among them', async (t) => {
  const h = await fakeHouse(t, { has: three });
  h.act(2, 'power', 'on');
  h.act(3, 'power', 'on');
  await h.clock.advance(DAY);
  assert.equal(h.view().often?.length, 2);
  h.store.tx((x) => h.house.forget(x, dev(2)));
  assert.equal(h.part(2), undefined);
  assert.deepEqual(h.view().often, [prt(3)]);
});

test('house.use: "Undo" to a value that nobody has looked at says when it was heard, and then what it was', async (t) => {
  const h = await chatHouse(t, (d) =>
    d
      .has(1, { ...lamp('Old lamp', false), told: { power: 'on', level: 40 } })
      .has(2, { ...lamp('Desk lamp'), told: { power: 'on' } }),
  );
  await h.house.read(prt(1));
  const heard = h.clock.now();
  const off = async (words: string) => {
    assert.equal(h.says(words), true);
    await h.clock.advance(10);
    return h.last().body.undo?.before.map((b) => [b.ability, b.value, b.at]);
  };
  const back = async (): Promise<string> => {
    h.taps(h.last().id, { action: 'undo' });
    await h.clock.advance(10);
    return h.last().body.line;
  };
  // Read a moment ago: it goes back to what he sees.
  assert.deepEqual(await off('turn off the old lamp'), [
    ['power', 'on', undefined],
    ['level', 40, undefined],
  ]);
  assert.equal(await back(), 'Set back as it was.');

  // It was so before, and has now said it once more.
  await h.house.read(prt(1));
  const later = h.clock.now();
  assert.ok(later > heard);
  await h.clock.advance(2 * 60_000);
  assert.deepEqual(await off('turn off the old lamp'), [
    ['power', 'on', later],
    ['level', 40, later],
  ]);
  assert.equal(await back(), 'Set back as last heard. “Old lamp”: 40%.');

  // One that tells by itself is so until it says something else, however long ago that was.
  await h.clock.advance(60 * 60_000);
  assert.deepEqual(await off('turn off the desk lamp'), [['power', 'on', undefined]]);
  assert.equal(await back(), 'Set back as it was.');
});
