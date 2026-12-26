import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeIs } from '../support/temp-store.ts';
import { type FakeDriver, fakeHouse, prt } from './support/fake-house.ts';

const lamp = (d: FakeDriver): unknown =>
  d.has(1, { name: 'Big lamp', kind: 'light', told: { power: 'off' } });

test('house.away: before a network is called home nothing starts, and what needs it says so (rule 2)', async (t) => {
  const h = await fakeHouse(t, { confirmed: false });
  await assert.rejects(h.house.find(), codeIs('house_not_home'));
  await assert.rejects(h.house.pair({ code: '1' }), codeIs('house_not_home'));
  await h.clock.advance(3_600_000);
  assert.equal(h.host.starts, 0);
  assert.deepEqual(
    [h.view().place, h.view().parts, h.view().line],
    ['unknown', [], 'No devices yet. Put one in pairing mode, or tell me what you have.'],
  );
  h.store.tx((x) => h.house.confirm(x, 'home'));
  await h.house.find();
  assert.equal(h.host.starts, 1);
});

test('house.away: the program runs for a search and for a device of ours, and at no other time (rule 1)', async (t) => {
  const h = await fakeHouse(t);
  await h.clock.advance(60_000);
  assert.equal(h.host.starts, 0);
  await h.house.find();
  await h.clock.advance(20_000);
  await h.house.find();
  await h.clock.advance(29_000);
  assert.deepEqual([h.host.starts, h.host.stops], [1, 0], 'a search that is asked for again goes on');
  await h.clock.advance(2_000);
  assert.equal(h.host.stops, 1);
});

test('house.away: in another network the program is stopped, each thing is out of reach and nothing is kept for later (rule 3)', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.driver.answers.set(prt(1), () => new Promise(() => undefined));
  const tap = h.act(1, 'power', 'on');
  await h.clock.advance(10);
  h.host.moves('cafe');
  await h.clock.advance(10);
  assert.equal((await h.house.ended(tap))[0]?.result, 'no_answer');
  assert.deepEqual(
    [h.view().place, h.part(1)?.reach, h.view().line],
    ['away', 'away', 'The server is not at home.'],
  );
  assert.equal(h.part(1)?.state[0]?.value, 'off');
  const late = h.act(1, 'power', 'on');
  assert.deepEqual(
    [late.outcomes[0]?.result, late.outcomes[0]?.words],
    ['away', 'The server is not at home.'],
  );
  assert.equal(h.house.answerOf(late.outcomes).code, 'house_not_home');
  await assert.rejects(h.house.read(prt(1)), codeIs('house_not_home'));
  h.driver.asked.length = 0;
  h.host.moves('home');
  await h.clock.advance(10);
  assert.deepEqual([h.view().place, h.part(1)?.reach], ['here', 'ok']);
  assert.deepEqual(h.driver.asked, [], 'nothing that was asked for meanwhile is done now');
});

test('house.lifecycle.moved: discoveries disappear as soon as the network becomes unknown', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.hears({ host: 'desk' });
  await h.clock.advance(200);
  assert.deepEqual(
    h.view().candidates.map((c) => c.key),
    ['matter:desk'],
  );
  h.host.moves('unknown');
  assert.equal(h.view().place, 'unknown');
  assert.deepEqual(h.view().candidates, []);
  h.host.moves('home');
  await h.house.keeper.settle();
  assert.deepEqual(h.view().candidates, []);
});

test('house.away: while it is not known where the server is, that is what is said, and it goes on by itself (R-464)', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.host.moves('unknown');
  await h.clock.advance(10);
  const words = 'I cannot tell yet whether the server is at home.';
  assert.deepEqual([h.view().place, h.part(1)?.reach, h.view().line], ['unknown', 'lost', words]);
  assert.equal(h.part(1)?.state[0]?.value, 'off', 'what it was is still shown');
  const act = h.act(1, 'power', 'on');
  assert.deepEqual([act.outcomes[0]?.result, act.outcomes[0]?.words], ['away', words]);
  await assert.rejects(h.house.find(), codeIs('house_not_home'));
  h.host.moves('home');
  await h.clock.advance(10);
  assert.deepEqual([h.view().place, h.part(1)?.reach], ['here', 'ok']);
});

test('house.away: with nothing of his too it says that it cannot tell yet, and no more than that', async (t) => {
  const h = await fakeHouse(t, { mark: 'unknown' });
  assert.equal(h.view().line, 'I cannot tell yet whether the server is at home.');
  h.host.moves(null);
  await h.clock.advance(10);
  assert.match(h.view().line, /not at your home/);
});

test('house.away: with nothing of his and in another network the empty page says why it cannot see', async (t) => {
  const h = await fakeHouse(t, { mark: 'cafe' });
  assert.equal(h.view().line, 'The server Mac is not at your home, so it cannot see your devices by itself.');
});

test('house.away: a program that ends is started again after 1, 2 and 4 seconds, and after 5 it is said (rule 23)', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  const before = h.host.starts;
  h.host.isBroken = true;
  h.host.dies();
  const act = h.act(1, 'power', 'on');
  assert.deepEqual([act.outcomes[0]?.result, act.outcomes[0]?.words], ['away', 'Reconnecting to the house']);
  assert.equal(h.house.answerOf(act.outcomes).code, 'house_away');
  await h.clock.advance(1_000);
  assert.equal(h.host.starts - before, 1);
  await h.clock.advance(2_000);
  assert.equal(h.host.starts - before, 2);
  assert.equal(h.view().line, 'Nothing is on.');
  await h.clock.advance(2_000);
  assert.equal(h.view().line, 'Reconnecting to the house');
  h.host.isBroken = false;
  await h.clock.advance(2_000);
  assert.equal(h.host.starts - before, 3);
  assert.equal(h.view().line, 'Nothing is on.');
  assert.equal((await h.house.ended(h.act(1, 'power', 'on')))[0]?.result, 'confirmed');
  assert.ok(!h.driver.asked.includes('pair'));
});
