import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, HouseNow, HouseReadAnswer, HouseView, Json } from '@xinu/proto';
import { type FakeDriver, fakeHouse, prt } from './support/fake-house.ts';

/**
 * What the house says in the moments that matter, word for word, for the tests of the apps: `RoomsModel` is played these
 * and the sample houses of the apps are held against them, so none of them is kinder than the house.
 * `XINU_WRITE_FIXTURES=1 node --test daemon/test/house/stories.test.ts` writes them anew.
 */
const FILE = join(import.meta.dirname, '../../../proto/fixtures/house.json');

/**
 * One word of the house in its order: what the stream says, what an act is answered, what a reading brings. With one that
 * says `again` stands what the house is read as then.
 */
type Word =
  | { at: number; now: HouseNow; view?: HouseView }
  | { at: number; answer: HouseActAnswer }
  | { at: number; read: HouseReadAnswer };
interface Story {
  view: HouseView;
  words: Word[];
}
type Teller = Awaited<ReturnType<typeof fakeHouse>> & { words: Word[] };

const SENT = () => Promise.resolve('sent' as const);
/** The route waits so long for an act and then says that it is under way. */
const ANSWER_MS = 3_200;

async function tell(
  t: TestContext,
  has: (d: FakeDriver) => void,
  goes: (h: Teller) => Promise<void | HouseView>,
): Promise<Story> {
  const h = await fakeHouse(t, { has });
  const words: Word[] = [];
  const before = h.view();
  h.live.told = (now) =>
    words.push({ at: h.clock.now(), now, ...(now.again === true ? { view: h.view() } : {}) });
  const view = (await goes({ ...h, words })) ?? before;
  h.live.told = () => undefined;
  return { view, words };
}
/** Somebody taps "Lock". The answer is told when it comes. */
async function locks(h: Teller): Promise<void> {
  const started = h.act(1, 'lock', 'locked');
  void h.house
    .ended(started, ANSWER_MS)
    .then((o) => h.words.push({ at: h.clock.now(), answer: h.house.answerOf(o) }));
  await h.clock.advance(1);
}

function stories(t: TestContext): Record<string, () => Promise<Story>> {
  const lock = (goes: (h: Teller) => Promise<void>) =>
    tell(
      t,
      (d) => {
        d.has(1, { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' } });
        d.answers.set(prt(1), SENT);
      },
      goes,
    );
  return {
    locked: () =>
      lock(async (h) => {
        await locks(h);
        await h.clock.advance(1_500);
        h.driver.tells(1, 'lock', 'locked');
        await h.clock.advance(1);
      }),
    jammed: () =>
      lock(async (h) => {
        await locks(h);
        await h.clock.advance(1_500);
        h.driver.tells(1, 'lock', 'jammed');
        await h.clock.advance(1);
      }),
    // It says yes and nothing more. Then somebody asks once more how it is.
    silent: () =>
      lock(async (h) => {
        await locks(h);
        await h.clock.advance(31_000);
        h.words.push({ at: h.clock.now(), read: await h.house.read(prt(1)) });
        await h.clock.advance(1);
      }),
    // The answer to the act is the last of these to arrive, when it is lost once on its way.
    opened: () =>
      lock(async (h) => {
        await locks(h);
        await h.clock.advance(1_500);
        h.driver.tells(1, 'lock', 'locked');
        await h.clock.advance(400);
        h.driver.tells(1, 'lock', 'unlocked');
        await h.clock.advance(1);
        const late = h.words.findIndex((w) => 'answer' in w);
        h.words.push(...h.words.splice(late, 1));
      }),
    // Its program ends and does not come up for ten minutes. Then it does.
    lost: () =>
      tell(
        t,
        (d) =>
          d
            .has(1, { name: 'Front door', kind: 'lock', told: { lock: 'locked' } })
            .has(2, { name: 'Lamp', kind: 'light', told: { power: 'on' } }),
        async (h) => {
          h.host.isBroken = true;
          h.host.dies();
          await h.clock.advance(600_000);
          h.host.isBroken = false;
          await h.clock.advance(60_000);
        },
      ),
    lamp: () =>
      tell(
        t,
        (d) => d.has(1, { name: 'Lamp', kind: 'light', told: { power: 'off' } }),
        async (h) => {
          const started = h.act(1, 'power', 'on');
          await h.clock.advance(1);
          h.words.push({ at: h.clock.now(), answer: h.house.answerOf(await h.house.ended(started)) });
        },
      ),
    firstEvening: () =>
      tell(
        t,
        () => undefined,
        async (h) => {
          await h.house.find();
          h.hears({ host: 'plug' });
          h.hears({ host: 'lamp', type: 'matter' });
          await h.clock.advance(200);
          h.words.length = 0;
          return h.view();
        },
      ),
    nextWeek: () =>
      tell(
        t,
        (d) => d.has(1, { name: 'Lamp', kind: 'light', told: { power: 'off' } }),
        async (h) => {
          await h.clock.advance(7 * 24 * 3_600_000);
          await h.house.find();
          await h.clock.advance(10);
          h.hears({ host: 'lamp', type: 'matter' });
          await h.clock.advance(200);
          h.words.length = 0;
          return h.view();
        },
      ),
  };
}

test('house.stories: what the apps are tested with is what the house says', async (t) => {
  const told: Record<string, Story> = {};
  // Each in a house of its own, which ends before the next begins.
  for (const name of Object.keys(stories(t)))
    await t.test(name, async (own) => {
      const story = await stories(own)[name]?.();
      if (story !== undefined) told[name] = story;
    });
  const plain = JSON.parse(JSON.stringify(told)) as Json;
  if (process.env['XINU_WRITE_FIXTURES'] === '1') writeFileSync(FILE, `${JSON.stringify(plain, null, 2)}\n`);
  assert.deepEqual(plain, JSON.parse(readFileSync(FILE, 'utf8')));
});
