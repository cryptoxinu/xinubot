import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, HouseCard } from '@xinu/proto';
import { FakeHousehold } from '../../../fakes/house/index.ts';
import { quietUntil } from '../../src/attention/quiet.ts';
import type { Value } from '../../src/house/model.ts';
import type { ActResult } from '../../src/house/ports.ts';
import { until } from '../support/model-lab.ts';
import { chatHouse } from './support/chat.ts';
import { prt } from './support/fake-house.ts';
import { nearHere } from './support/near-here.ts';
import { act, now, withHouse } from './support/with-daemon.ts';

type First = 'alone' | 'paused';

test('daemon.house_speakers: Undo from the phone leaves a room that failed to separate at 25', async (t) => {
  const { d, home } = await withHouse(t, [], nearHere());
  const sonos = new FakeHousehold();
  t.after(sonos.close);
  const kitchen = sonos.speaker('Kitchen', { volume: 40 });
  const hall = sonos.speaker('Hall');
  for (const speaker of [kitchen, hall]) home.others.add(await sonos.on(speaker));
  const house = d.host.port('house');
  await house.find();
  const candidate = `sonos:${kitchen.ref}`;
  await until(
    'both speakers are heard',
    () => now(d).candidates.filter((c) => c.driver === 'sonos').length === 2,
  );
  await d.phone.change('POST', '/house/pair', { candidate, proof: {} });
  await until('both speakers are in Rooms', () => now(d).parts.length === 2);
  const id = (name: string) => now(d).parts.find((p) => p.name.startsWith(name))?.id ?? assert.fail(name);
  // The owner tries the account before a rule may use it.
  const play = { part: id('Hall'), ability: 'media', value: 'playing', tTap: d.host.clock.now() };
  assert.equal((await act<HouseActAnswer>(d, play)).outcomes[0]?.result, 'confirmed');
  const threadId = await d.thread();
  const night = () => d.store.readTx((r) => quietUntil(r, d.host.clock.now())) !== null;
  for (let i = 0; i < 24 && !night(); i++) d.setClock(60 * 60_000);
  assert.ok(night());
  const targets = [{ part: id('Kitchen'), ability: 'media' as const, value: { with: id('Hall') } }];
  const started = d.store.tx((x) => d.host.port('houseTalk').do(x, { threadId }, targets, 'rule:night'));
  const [join] = await house.ended(started);
  assert.equal(join?.result, 'confirmed', join?.words);
  assert.deepEqual([kitchen.lead, kitchen.volume], [hall.ref, 25]);
  const [card] = d.rows("SELECT id FROM cards WHERE kind = 'house' AND thread_id = ?", threadId);
  const cardId = String(card?.['id']);
  const line = () => {
    const [row] = d.rows('SELECT body FROM cards WHERE id = ?', cardId);
    return (JSON.parse(String(row?.['body'])) as HouseCard).line;
  };
  Object.assign(kitchen, { lies: true, losesNext: true });
  await d.phone.change('POST', `/cards/${cardId}/answer`, {
    answer: { action: 'undo' },
    until: d.host.clock.now() + 60_000,
  });
  await until('the card reports the lost answer', () => line().includes('did not answer'));
  assert.ok(kitchen.asked.includes('BecomeCoordinatorOfStandaloneGroup'));
  const volumes = kitchen.asked.filter((a) => a.startsWith('SetVolume '));
  assert.deepEqual(volumes, ['SetVolume 25']);
  assert.deepEqual([kitchen.lead, hall.play, kitchen.volume], [hall.ref, 'PLAYING', 25]);
});

/** A bot has started music by night. The speaker reports the level it took before it began to play. */
async function byNight(t: TestContext, first: First, answer: ActResult['result']) {
  const h = await chatHouse(t, (d) => {
    d.has(1, {
      name: 'Kitchen',
      kind: 'speaker',
      limits: { plays: ['together'] },
      told: { media: { play: 'paused', with: [], volume: 40 } },
    });
    d.has(2, { name: 'Hall', kind: 'speaker', told: { media: { play: 'playing', volume: 20 } } });
  });
  const night = () => h.store.readTx((r) => quietUntil(r, h.clock.now())) !== null;
  for (let i = 0; i < 24 && !night(); i++) h.clock.set(60 * 60_000);
  assert.ok(night());
  const { runId, threadId } = h.wrote('Play in the kitchen');
  const value = first === 'alone' ? { with: prt(2) } : 'playing';
  const targets = [{ part: prt(1), ability: 'media' as const, value }];
  h.store.tx((x) => h.talk.do(x, { threadId, runId }, targets, 'rule:night'));
  await h.clock.advance(20);
  const playing = { play: 'playing', with: first === 'alone' ? [prt(2)] : [], volume: 25 };
  h.driver.tells(1, 'media', playing);
  await h.clock.advance(20);
  const asked: Value[] = [];
  const act = h.driver.act.bind(h.driver);
  h.driver.act = (part, ability, value, options) => {
    asked.push(value);
    return act(part, ability, value, options);
  };
  h.driver.answers.set(prt(1), () => {
    h.driver.answers.delete(prt(1));
    return Promise.resolve(answer);
  });
  h.taps(h.last().id, { action: 'undo' });
  await h.clock.advance(20);
  const confirms = async () => {
    h.driver.tells(1, 'media', { ...playing, play: 'paused', with: [] });
    await h.clock.advance(20);
  };
  return { ...h, asked, playing, confirms };
}

for (const first of ['alone', 'paused'] as const) {
  test(`house.media.undo: refusal of "${first}" leaves the music at 25`, async (t) => {
    const h = await byNight(t, first, 'refused');
    assert.deepEqual(h.asked, [first]);
    assert.deepEqual(h.driver.parts.get(prt(1))?.told.media, h.playing);
    assert.match(h.last().body.line, /did not take that/);
    assert.equal(h.last().body.undo, undefined);
  });

  test(`house.media.undo: only confirmation of "${first}" releases the volume`, async (t) => {
    const h = await byNight(t, first, 'sent');
    assert.deepEqual(h.asked, [first]);
    assert.equal(h.last().body.line, 'Setting it back.');
    await h.confirms();
    assert.deepEqual(h.asked, [first, { volume: 40 }]);
    assert.equal(h.last().body.line, 'Set back as it was.');
  });

  test(`house.media.undo: no answer to "${first}" ends the wait, even if heard later`, async (t) => {
    const h = await byNight(t, first, 'sent');
    await h.clock.advance(3_100);
    assert.deepEqual(h.asked, [first]);
    assert.match(h.last().body.line, /did not answer/);
    await h.confirms();
    assert.deepEqual(h.asked, [first]);
    assert.doesNotMatch(h.last().body.line, /Set back as it was/);
  });
}

test('house.media.undo: a restart during separation finds no volume to send', async (t) => {
  const h = await byNight(t, 'alone', 'sent');
  const again = h.make();
  try {
    await again.begin();
    await again.keeper.settle();
    assert.deepEqual(h.asked, ['alone']);
    assert.match(h.last().body.line, /restarted/);
    assert.equal(h.last().body.undo, undefined);
  } finally {
    await again.end();
  }
});

test('house.media.undo: a newer volume wins while separation is pending', async (t) => {
  const h = await byNight(t, 'alone', 'sent');
  h.act(1, 'media', { volume: 15 });
  await h.clock.advance(20);
  await h.confirms();
  assert.deepEqual(h.asked, ['alone', { volume: 15 }]);
  assert.match(h.last().body.line, /something else was asked/);
});

test('house.media.undo: "Undo" gives back what it was, also above a limit set since', async (t) => {
  const h = await byNight(t, 'paused', 'sent');
  h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { loudest: 30 }));
  await h.confirms();
  assert.deepEqual(h.asked, ['paused', { volume: 40 }]);
  assert.equal(h.last().body.line, 'Set back as it was.');
});

test('house.media.undo: the card waits for the volume and reports its refusal', async (t) => {
  const h = await byNight(t, 'alone', 'sent');
  const answer = Promise.withResolvers<'refused'>();
  h.driver.answers.set(prt(1), () => answer.promise);
  await h.confirms();
  assert.deepEqual(h.asked, ['alone', { volume: 40 }]);
  assert.equal(h.last().body.line, 'Setting it back.');
  answer.resolve('refused');
  await h.clock.advance(20);
  assert.match(h.last().body.line, /did not take that/);
  assert.doesNotMatch(h.last().body.line, /Set back as it was/);
});

test('house.media.undo: a muted volume match cannot finish an audible restore', async (t) => {
  const h = await byNight(t, 'alone', 'sent');
  h.driver.answers.set(prt(1), () => Promise.resolve('sent'));
  await h.confirms();
  assert.deepEqual(h.asked, ['alone', { volume: 40 }]);
  h.driver.tells(1, 'media', { volume: 40, muted: true });
  await h.clock.advance(20);
  assert.equal(h.last().body.line, 'Setting it back.');
  h.driver.tells(1, 'media', { volume: 40 });
  await h.clock.advance(20);
  assert.equal(h.last().body.line, 'Set back as it was.');
});

test('house.media.undo: regrouping before the restore keeps the night volume', async (t) => {
  const h = await byNight(t, 'alone', 'sent');
  // Deliver both reports before the waiter for the first answer can start the restore.
  h.store.tx((x) => {
    for (const value of [{ ...h.playing, with: [] }, h.playing])
      h.house.acts.told(x, { part: prt(1), ability: 'media', value, at: h.clock.now(), source: 'told' });
  });
  await h.clock.advance(20);
  assert.deepEqual(h.asked, ['alone']);
  assert.match(h.last().body.line, /could not confirm/);
});
