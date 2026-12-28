import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import { whyNotIn } from '../../../src/house/rules/why-not.ts';
import { questionIn } from '../../../src/house/rules/why.ts';
import { MINUTE } from '../../support/scheduler-lab.ts';
import { type FakeDriver, prt } from '../support/fake-house.ts';
import { type RulesLab, rulesLab } from '../support/rules-lab.ts';

/** What the owner asks, the thing or the routine that is meant, how it is not, and when. */
const ASKED: readonly [string, string, string | null, string?][] = [
  ['Why did the hall light not go off?', 'the hall light', 'off'],
  ['why did the hall light not go off last night?', 'the hall light', 'off', 'last night'],
  ["Why didn't the hall light go off?", 'the hall light', 'off'],
  ['why didn’t the hall light turn off when I left', 'the hall light', 'off'],
  ['why did the kitchen lights never come on', 'the kitchen lights', 'on'],
  ["why wasn't the hall light turned off yesterday", 'the hall light', 'off', 'yesterday'],
  ["why isn't the hall light off", 'the hall light', 'off'],
  ["why hasn't the bedroom blind closed", 'the bedroom blind', 'closed'],
  ['Why did the leaving routine not run?', 'the leaving routine', null],
  ["why didn't leaving run this morning", 'leaving', null, 'this morning'],
  ["why doesn't evening light work", 'evening light', null],
];
const NONE = [
  ...['why did the hall light go off?', 'why not', "why didn't you", 'turn the hall light off', ''],
  ...['why is the sky not blue', "why didn't you tell me", 'why did it not rain'],
];

test('house.why_not: the questions are read as they are meant, and none of them is one of "why did it"', () => {
  for (const [words, thing, state, when = null] of ASKED) {
    const q = whyNotIn(words);
    assert.deepEqual([q?.thing.join(' '), q?.state, q?.when], [thing, state, when], words);
  }
  for (const words of NONE) assert.equal(whyNotIn(words), null, words);
  assert.equal(questionIn("why didn't the hall light go off"), null);
});

const [HALL, SENSOR, FISH] = [1, 2, 3] as const;
const things = (d: FakeDriver): void => {
  d.has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'on', level: 80 } });
  d.has(SENSOR, {
    name: 'Hall sensor',
    kind: 'sensor',
    told: { sensor: { motion: false, temperature: 205 } },
  });
  d.has(FISH, { name: 'Fish tank', kind: 'plug', told: { power: 'on' } });
};
const lab = (t: TestContext): Promise<RulesLab> => rulesLab(t, things);
const says = (l: RulesLab, device: string, state: 'home' | 'away' | 'unknown') =>
  l.b.route(
    'POST /house/presence',
    { body: { clientOpId: `op-${device}-${l.b.clock.now()}`, state, at: l.b.clock.now() } },
    { ...l.b.context(), deviceId: device, kind: 'phone' } as never,
  );
const OFF = { part: prt(HALL), ability: 'power' as const, value: 'off' };
const LEAVING: HouseRule = { when: { presence: 'last_leaves' }, do: [OFF] };
const WHY = 'Why did the hall light not go off?';

test('house.why_not: a rule that goes by who is home says that no phone tells it, and the card says so before', async (t) => {
  const l = await lab(t);
  const { shown, id } = l.wishes('Leaving', LEAVING);
  assert.equal(shown.presence, 'untold');
  assert.match(l.asks(WHY)?.line ?? '', /^“Leaving” is not on\.$/);
  await l.b.accept(id, { plain: true });
  await l.passes(MINUTE);
  assert.match(l.asks(WHY)?.line ?? '', /^“Leaving” goes by who is home\. No phone of yours tells me /);
  assert.match(l.asks('Why did leaving not run?')?.line ?? '', /No phone of yours tells me /);

  const phone = l.enrolled('My phone');
  await says(l, phone, 'home');
  assert.equal(l.wishes('Leaving again', LEAVING).shown.presence, 'told');
  await l.passes(MINUTE);
  assert.match(
    l.asks(WHY)?.line ?? '',
    /did not start in that time\. .*“My phone” last said that it is home\./,
  );
  await says(l, phone, 'unknown');
  assert.match(l.asks(WHY)?.line ?? '', /No phone of yours tells me /);
  assert.deepEqual(l.acts(), [], 'who stops telling has not left');
  assert.deepEqual(l.lab.runs(), [], 'no run, so no model');
});

test('house.why_not: a start that did nothing says which condition was not met, and one that did it says when', async (t) => {
  const l = await lab(t);
  const motion = { sensor: prt(SENSOR), what: 'motion' as const, value: true };
  await l.on('Quiet hall', {
    when: motion,
    onlyIf: [{ state: prt(FISH), ability: 'power', is: 'off' }],
    do: [OFF],
  });
  const moves = (on: boolean) => l.tells(SENSOR, 'sensor', { motion: on, temperature: 205 });
  await moves(true);
  assert.deepEqual(l.acts(), []);
  assert.match(
    l.asks(WHY)?.line ?? '',
    /^“Quiet hall” started at \d\d:\d\d and did nothing, because it runs only if .*Fish tank.*\.$/,
  );
  await l.tells(FISH, 'power', 'off', 'switch');
  await moves(false);
  await l.passes(5 * MINUTE, MINUTE);
  await moves(true);
  await l.passes(2_000, 500);
  assert.equal(l.acts().length, 1);
  await l.tells(HALL, 'power', 'on', 'switch');
  assert.match(
    l.asks(WHY)?.line ?? '',
    /^“Quiet hall” did it at \d\d:\d\d, and something else changed it after that\.$/,
  );
});

test('house.why_not: what another talk alone may see is not told here, and a thing without a routine is said to have none', async (t) => {
  const l = await lab(t);
  assert.match(l.asks(WHY)?.line ?? '', /^No routine of yours is there to turn off .*hall light\.$/i);
  const hidden = l.privateTalk(l.b.phone.deviceId);
  await l.on('Surprise party', LEAVING, undefined, hidden);
  const said = l.asks(WHY)?.line ?? '';
  assert.match(said, /^Another routine is there to turn off .*, and this chat does not show it\.$/);
  assert.doesNotMatch(said, /Surprise|home/);
  assert.match(l.asks(WHY, hidden)?.line ?? '', /^“Surprise party” /);
  assert.equal(l.asks('Why did surprise party not run?'), null);
  for (const words of ['why is the sky not blue', "why didn't the shop open"])
    assert.equal(l.asks(words), null, words);
});
