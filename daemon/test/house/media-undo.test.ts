import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { quietUntil } from '../../src/attention/quiet.ts';
import type { Value } from '../../src/house/model.ts';
import type { ActResult } from '../../src/house/ports.ts';
import { chatHouse } from './support/chat.ts';
import { prt } from './support/fake-house.ts';

type First = 'alone' | 'paused';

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
  h.store.tx((x) => h.talk.do(x, { threadId, runId }, targets, `bot:${runId}`));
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

test('house.media.undo: the restored volume stays within the current limit', async (t) => {
  const h = await byNight(t, 'paused', 'sent');
  h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { loudest: 30 }));
  await h.confirms();
  assert.deepEqual(h.asked, ['paused', { volume: 30 }]);
  assert.match(h.last().body.line, /no higher than 30/);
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
