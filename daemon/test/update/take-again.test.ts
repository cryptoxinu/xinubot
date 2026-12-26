import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import type { Host } from '../../src/host.ts';
import { againIn, putAgain } from '../../src/update/state.ts';
import { TakesAgain } from '../../src/update/take-again.ts';
import type { TakenAway } from '../../src/update/taken.ts';
import { tempStore } from '../support/temp-store.ts';

const MINUTE = 60_000;

/** What a way back has left to do, on the real store. */
function owing(t: TestContext, taken: TakenAway) {
  const s = tempStore(t);
  s.thread();
  const owe = (v: TakenAway): void => s.store.tx((tx) => putAgain(tx, v, 1));
  owe(taken);
  /** A new start knows only what is written down. */
  const start = (): TakesAgain =>
    new TakesAgain({
      host: () => s as unknown as Host,
      wait: (ms) => new Promise((resolve) => void s.clock.setTimer(ms, () => resolve())),
      isOver: () => false,
    });
  return Object.assign(s, {
    ...{ owe, start },
    left: () => Object.keys(s.store.readTx(againIn)),
    holdsUp: (again: TakesAgain) => s.store.readTx((r) => again.holdsUp(r)),
    told: () =>
      s.store.readTx((r) =>
        r
          .prepare(
            `SELECT state, json_extract(body, '$.text') AS text FROM cards
             WHERE json_extract(body, '$.code') = 'update_rest_waits' ORDER BY id`,
          )
          .all([])
          .map((row) => [String(row['state']), String(row['text'])]),
      ),
  });
}

test('update.rest: the owner hears once what holds their bots up and what they can do, until it is done', async (t) => {
  const s = owing(t, { bots: ['ada'], automations: ['off ada/shop'], house: ['dev_1'] });
  const again = s.start();
  let full = true;
  const fails = (): Promise<void> =>
    full ? Promise.reject(new XinuError('disk_low', 'the disk is full')) : Promise.resolve();
  again.on('bots', fails);
  again.on('automations', () => Promise.resolve());
  again.on('house', () => Promise.resolve());
  assert.match(s.holdsUp(again) ?? '', /^First the bots .* and the automations .* Try it in a moment$/);
  again.begin();
  await s.clock.advance(9 * MINUTE);
  assert.deepEqual([s.left(), s.told()], [['bots'], []], 'nobody is told of what may be over in a moment');
  assert.match(s.holdsUp(again) ?? '', /the bots that you had put away .* The disk of your Mac is full\./);
  assert.doesNotMatch(s.holdsUp(again) ?? '', /automations|ada|\.$/);
  await s.clock.advance(30 * MINUTE);
  const [[state, text] = [], ...more] = s.told();
  assert.deepEqual([state, more], ['open', []]);
  assert.match(text ?? '', /the bots that you had put away could not .* Make room on it/);

  full = false;
  await s.clock.advance(MINUTE);
  assert.deepEqual([s.left(), s.holdsUp(again)], [[], null]);
  assert.deepEqual(
    s.told().map(([is]) => is),
    ['superseded'],
  );
});

test('update.rest: a try without an end is told too, and a new start says it no second time', async (t) => {
  const s = owing(t, { features: ['trackers'] });
  for (let start = 1; start <= 2; start += 1) {
    const again = s.start();
    again.on('features', () => new Promise(() => undefined));
    again.begin();
    await s.clock.advance(11 * MINUTE);
    s.clock.forget();
  }
  const [[, text] = [], ...more] = s.told();
  assert.deepEqual(more, []);
  assert.match(text ?? '', /the parts on trial that you had switched off .* tries it again each minute/);
});

test('update.rest: a house that does not answer holds up no second try of what the bots wait for', async (t) => {
  const s = owing(t, { bots: ['ada'], house: ['dev_1'] });
  const again = s.start();
  let tries = 0;
  again.on('house', () => new Promise(() => undefined));
  again.on('bots', () => ((tries += 1) === 1 ? Promise.reject(new Error('busy')) : Promise.resolve()));
  again.begin();
  await s.clock.advance(0);
  assert.deepEqual([tries, s.left()], [1, ['bots', 'house']]);
  await s.clock.advance(MINUTE);
  assert.deepEqual([tries, s.left(), s.holdsUp(again)], [2, ['house'], null]);
});
