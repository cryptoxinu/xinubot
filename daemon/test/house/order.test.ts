import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatHouse } from './support/chat.ts';
import { type FakeDriver, LAKE, THERE, dev, fakeHouse, prt } from './support/fake-house.ts';

// R-537: a state is of now only by the newest word of the thing itself. Whatever else is known of it is said to be that.

const unlocked = { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' } } as const;
const SENT = () => Promise.resolve('sent' as const);

/** A lock that was asked, said yes and then nothing more. */
async function lockThatSaidNothing(t: Parameters<typeof fakeHouse>[0]) {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { ...unlocked, told: { ...unlocked.told, sensor: { battery: 80 } } }),
  });
  h.driver.answers.set(prt(1), SENT);
  h.act(1, 'lock', 'locked');
  await h.clock.advance(30_100);
  return h;
}

test('house.order: a lock that was asked and said nothing is not known, until it says itself what it is', async (t) => {
  const h = await lockThatSaidNothing(t);
  assert.equal(h.part(1)?.reach, 'unconfirmed');
  assert.equal(h.part(1)?.asked, undefined);
  assert.deepEqual(
    h.live.last.get(prt(1))?.parts.map((p) => [p.reach, p.asked]),
    [['unconfirmed', undefined]],
    'who looks at it hears it in the same word that ends the asking',
  );
  assert.match(h.view().line, /^The lock did not confirm\. Check the door\.$/);

  // That it can be reached, and how full its battery is, says nothing about the bolt.
  h.driver.isNow(1, 'no_answer');
  h.driver.isNow(1, 'ok');
  h.driver.tells(1, 'sensor', { battery: 79 });
  await h.clock.advance(10);
  assert.equal(h.part(1)?.reach, 'unconfirmed');
  // The same word as before is a word of now.
  h.driver.tells(1, 'lock', 'unlocked');
  await h.clock.advance(10);
  assert.equal(h.part(1)?.reach, 'ok');
  assert.match(h.view().line, /^“Front door” is unlocked\.$/);
});

test('house.order: "Check again" is an answer, with the time of the house on it', async (t) => {
  const h = await lockThatSaidNothing(t);
  await h.clock.advance(5_000);
  const { part, asOf } = await h.house.read(prt(1));
  assert.deepEqual([part.reach, part.state[0]?.value, asOf], ['ok', 'unlocked', h.clock.now()]);
});

test('house.order: a restart in the middle of locking leaves the lock not known', async (t) => {
  const h = await fakeHouse(t, { has: (d) => d.has(1, unlocked) });
  h.driver.answers.set(prt(1), SENT);
  h.act(1, 'lock', 'locked');
  await h.clock.advance(1_000);
  // Another daemon on the same store, as after a crash.
  const again = h.make();
  await again.begin();
  const [door] = h.store.readTx((r) => again.view(r)).parts;
  assert.deepEqual([door?.reach, door?.state[0]?.value], ['unconfirmed', 'unlocked']);
  await again.end();
});

test('house.order: a lamp that says yes and nothing more is there: nobody goes to bed on it', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Lamp', kind: 'light', told: { power: 'on' } }),
  });
  h.driver.answers.set(prt(1), SENT);
  h.act(1, 'power', 'off');
  await h.clock.advance(3_100);
  assert.equal(h.part(1)?.reach, 'ok');
});

test('house.order: of two taps the later one counts, also when it is the first to get here', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Lamp', kind: 'light', told: { power: 'on' } }),
  });
  const tap = (value: string, tTap: number, cause: `you:${string}` = 'you:dev_1') =>
    h.store.tx((x) => h.house.start(x, [{ part: prt(1), ability: 'power', value }], cause, tTap));
  const now = h.clock.now();
  tap('off', now);
  await h.clock.advance(10);
  // The first tap had lost its way, and its phone sent it once more.
  const late = tap('on', now - 1_500);
  assert.deepEqual(
    late.outcomes.map((o) => [o.result, o.words]),
    [['replaced', '“Lamp”: something else was asked of it since.']],
  );
  await h.clock.advance(10);
  assert.deepEqual(h.driver.asked, ['act power "off"']);
  assert.equal(h.part(1)?.state[0]?.value, 'off');
  // Another phone has a clock of its own, and one that was set back is no order either.
  assert.deepEqual(tap('on', now - 1_500, 'you:dev_2').outcomes, []);
  assert.deepEqual(tap('off', now - 3_600_000).outcomes, []);
});

test('house.order: the line calls a silent lock by its name, and says of no other that it is locked beside it', async (t) => {
  const lamp = (name: string) => ({ name, kind: 'light', told: { power: 'on' } }) as const;
  const h = await fakeHouse(t, {
    has: (d: FakeDriver) =>
      d
        .has(1, { ...unlocked, told: { lock: 'locked' } })
        .has(2, { ...unlocked, name: 'Back door', told: { lock: 'locked' } })
        .has(3, lamp('Desk lamp'))
        .has(4, lamp('Shelf lamp')),
  });
  h.driver.isNow(2, 'no_answer');
  h.driver.isNow(3, 'no_answer');
  await h.clock.advance(10);
  // The lamp that is silent is not counted as on either.
  assert.equal(h.view().line, '1 thing is on. “Back door” and 1 other thing do not answer.');
  h.driver.isNow(1, 'no_answer');
  await h.clock.advance(10);
  assert.doesNotMatch(h.view().line, /is locked/);
});

test('house.order: what plays and what cleans is on', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'Radio', kind: 'speaker', told: { media: { play: 'playing' } } })
        .has(2, { name: 'Robot', kind: 'vacuum', told: { vacuum: 'cleaning' } })
        .has(3, { name: 'Box', kind: 'speaker', told: { media: { play: 'paused' } } }),
  });
  assert.deepEqual([h.view().counts.on, h.view().line], [2, '2 things are on.']);
});

test('house.order: a card says when its things were so, and who said it', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, unlocked));
  h.driver.answers.set(prt(1), SENT);
  const told = h.part(1)?.state[0]?.at;
  h.says('lock the front door');
  await h.clock.advance(2_000);
  const { state, at, source } = h.last().body.parts[0] ?? {};
  assert.deepEqual([state?.value, at, source], ['unlocked', told, 'told']);
  h.driver.tells(1, 'lock', 'locked');
  await h.clock.advance(1);
  const after = h.last().body.parts[0];
  assert.deepEqual([after?.state?.value, after?.source], ['locked', 'set']);
  assert.ok((after?.at ?? 0) > (at ?? 0));
});

test('house.order: a device that has not said what it is can be seen, and removed', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Plug', kind: 'plug', told: { power: 'on' }, model: 'Mini P110' }),
  });
  assert.deepEqual(h.view().bare, []);
  // It is asked anew what it is, and has not answered yet when its rows are gone.
  h.store.tx((x) => x.prepare('DELETE FROM house_parts').run([]));
  assert.deepEqual(
    h.view().bare?.map((d) => [d.id, d.name, d.kind, d.reach]),
    [[dev(1), 'Mini P110', 'plug', 'ok']],
  );
  assert.equal(h.view().line, '1 device has not said yet what it is.');
  await h.house.leave(dev(1));
  h.store.tx((x) => h.house.forget(x, dev(1)));
  assert.deepEqual(h.view().bare, []);
});

test('house.order: an act that waits for the one before it goes out within 3 seconds or not at all (R-537, point 7)', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Blind', kind: 'blind', told: { cover: { position: 100, moving: false } } }),
  });
  let answers = (): void => undefined;
  const holds = () => new Promise<'confirmed'>((resolve) => (answers = () => resolve('confirmed')));
  const sent = () => h.driver.asked.filter((a) => a.startsWith('act'));
  /** Two taps, 100 ms apart. The blind answers the first one after `ms`, and the second one at once. */
  const taps = async (first: number, second: number, ms: number) => {
    h.driver.asked.length = 0;
    h.driver.answers.set(prt(1), holds);
    h.act(1, 'cover', first);
    await h.clock.advance(100);
    const last = h.act(1, 'cover', second);
    await h.clock.advance(ms - 100);
    assert.deepEqual(sent(), [`act cover ${first}`], 'one at a time');
    h.driver.answers.delete(prt(1));
    answers();
    await h.clock.advance(10);
    return h.house.ended(last);
  };
  assert.equal((await taps(40, 60, 1_000))[0]?.result, 'confirmed');
  assert.deepEqual(sent(), ['act cover 40', 'act cover 60']);
  const [late] = await taps(20, 80, 8_000);
  assert.deepEqual(sent(), ['act cover 20'], 'nothing moves so long after the tap');
  assert.equal(late?.result, 'no_answer');
});

test('house.order: an unanswered dispatch keeps its notice until a conversation exists', async (t) => {
  const h = await fakeHouse(t, {
    there: (d) => void d.has(11, { name: 'Lamp', kind: 'light', told: { power: 'off' } }, THERE),
  });
  h.lakeHost.moves(null);
  await h.house.homes.of(LAKE).keeper.settle();
  h.act(11, 'power', 'on');
  const sweep = () => h.store.tx((x) => h.house.homes.sweep(x));
  h.store.tx((x) => x.prepare("UPDATE house_waiting SET state='sent',dispatch=99999").run([]));
  sweep();
  assert.deepEqual(h.said(), []);
  h.hasThread();
  sweep();
  sweep();
  assert.equal(h.said().length, 1);
  assert.match(h.said()[0] ?? '', /Lake house.*did not send it again/);
});

test('house.order: Stop supersedes a waiting blind and Undo keeps its quiet setting', async (t) => {
  const h = await fakeHouse(t, {
    there: (d) => {
      d.has(11, { name: 'Blind', kind: 'blind', told: { cover: { position: 100, moving: false } } }, THERE);
      d.has(12, { name: 'Bedside', kind: 'light', told: { power: 'off', level: 10 } }, THERE);
    },
  });
  h.hasThread();
  h.lakeHost.moves(null);
  await h.house.homes.of(LAKE).keeper.settle();
  assert.match(h.act(11, 'cover', 0).outcomes[0]?.words ?? '', /within 10 minutes/);
  h.act(11, 'cover', 'stop');
  assert.deepEqual(
    h.store.readTx((r) => r.prepare('SELECT id FROM house_waiting').all([])),
    [],
  );
  h.store.tx((x) =>
    h.house.start(x, [{ part: prt(12), ability: 'level', value: 35, quiet: true }], 'you:dev_1'),
  );
  h.lakeHost.moves('lake');
  await h.house.homes.of(LAKE).keeper.settle();
  await h.clock.advance(21000);
  assert.deepEqual(
    h.lake.asked.filter((a) => a.startsWith('act')),
    ['act level 35 quiet'],
  );
});
