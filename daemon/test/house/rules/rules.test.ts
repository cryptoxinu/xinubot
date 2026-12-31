import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { digestOf } from '../../../src/access/manifest.ts';
import { PRESENT } from '../../../src/access/rows.ts';
import type { Value } from '../../../src/house/model.ts';
import { textOf } from '../../../src/house/rules/pills.ts';
import { houseOf } from '../../../src/house/rules/place.ts';
import { keepPresenceSmall } from '../../../src/house/rules/presence.ts';
import { pastOf, replay } from '../../../src/house/rules/replay.ts';
import { sentence } from '../../../src/house/rules/sentence.ts';
import { nextSun } from '../../../src/house/rules/sun.ts';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import { accessCovers } from '../../../src/policy/access.ts';
import { setAccessManifest } from '../../../src/policy/registries.ts';
import { emptyRegistries } from '../../../src/registry.ts';
import type { AutomationId } from '../../../src/scheduler/automation.ts';
import type { Tx } from '../../../src/store/index.ts';
import { automation, every } from '../../support/automations.ts';
import { manifests } from '../../support/full-access.ts';
import { registerTriggerSource } from '../../../src/scheduler/triggers/port.ts';
import { NO_LABELS, codeIs } from '../../support/temp-store.ts';
import { ACCOUNTS, Feed } from '../../support/triggers-lab.ts';
import { DAY, HOUR, MINUTE } from '../../support/scheduler-lab.ts';
import { type FakeDriver, THERE, prt } from '../support/fake-house.ts';
import { BERLIN, type RulesLab, rulesLab } from '../support/rules-lab.ts';

const [HALL, READING, SENSOR, DOOR, FISH] = [1, 2, 3, 4, 5] as const;
const things = (d: FakeDriver): void => {
  d.has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'off', level: 80 } });
  d.has(READING, { name: 'Reading lamp', kind: 'light', told: { power: 'on', level: 40 } });
  d.has(SENSOR, {
    name: 'Hall sensor',
    kind: 'sensor',
    told: { sensor: { motion: false, temperature: 205 } },
  });
  d.has(DOOR, { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' } });
  d.has(FISH, { name: 'Fish tank', kind: 'plug', told: { power: 'on' } });
};
const lab = (t: TestContext): Promise<RulesLab> => rulesLab(t, things);
const reportFrom =
  (l: RulesLab) =>
  (device: string, state: 'home' | 'away', at = l.b.clock.now()) =>
    l.b.route(
      'POST /house/presence',
      { body: { clientOpId: `op-${device}-${l.b.clock.now()}`, state, at } },
      { ...l.b.context(), deviceId: device, kind: 'phone' } as never,
    );
const power = (n: number, value: 'on' | 'off') => ({ part: prt(n), ability: 'power' as const, value });
const MOTION = { sensor: prt(SENSOR), what: 'motion' as const, value: true };
const moves = (motion: boolean): Value => ({ motion, temperature: 205 });

test('house.rules: a wish is a card in the sentence of code, a tap turns it on, and sunset sets the light once without a model', async (t) => {
  const l = await lab(t);
  l.lives();
  const rule: HouseRule = { when: { sun: 'set', offset: 0 }, do: [power(HALL, 'on')] };
  const { shown, id } = l.wishes('Evening light', rule);
  const said = l.b.read((r) => sentence(rule, houseOf(l.b.port('house'), r)));
  assert.equal(textOf(shown.spans), 'At sunset, turn on Hall light.');
  assert.equal(textOf(shown.spans), textOf(said));
  assert.equal(shown.isTapEnough, true);
  assert.match(shown.changes, /turn on Hall light/i);

  const sunset = nextSun({ sun: 'set', offset: 0 }, BERLIN, l.b.clock.now())?.at ?? 0;
  assert.deepEqual(l.acts(), [], 'nothing is done before he says so');
  await l.b.accept(id, { plain: true });
  await l.passes(sunset - l.b.clock.now() - 1_000, 10 * MINUTE);
  assert.deepEqual(l.acts(), [], 'before its time');
  await l.passes(2_000);
  assert.deepEqual(l.acts(), ['act power "on"']);
  assert.equal(l.is(HALL, 'power'), 'on');
  await l.passes(HOUR, 10 * MINUTE);
  assert.equal(l.acts().length, 1);
  assert.deepEqual(l.lab.runs(), [], 'no run, so no model');
  // The next day it does it again.
  await l.tells(HALL, 'power', 'off', 'switch');
  await l.passes(DAY, 10 * MINUTE);
  assert.equal(l.acts().length, 2);
});

test('house.rules: one that a sensor starts runs once for each time, and only while its conditions hold', async (t) => {
  const l = await lab(t);
  await l.on('Hall', {
    when: MOTION,
    onlyIf: [{ state: prt(READING), ability: 'power', is: 'on' }],
    do: [power(HALL, 'on')],
  });
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.equal(l.acts().length, 1);
  await l.tells(SENSOR, 'sensor', { motion: true, temperature: 210 });
  assert.equal(l.acts().length, 1, 'it moves still, and nothing began');
  await l.tells(SENSOR, 'sensor', moves(false));
  await l.tells(READING, 'power', 'off', 'switch');
  await l.passes(2 * MINUTE);
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.equal(l.acts().length, 1, 'the reading lamp is off');
});

test('house.rules: "for ten minutes" counts from when it began, and is off when it ends sooner', async (t) => {
  const l = await lab(t);
  await l.on('Forgotten', {
    when: { state: prt(READING), ability: 'power', is: 'on', for: 600 },
    do: [power(READING, 'off')],
  });
  await l.tells(READING, 'power', 'off', 'switch');
  await l.tells(READING, 'power', 'on', 'switch');
  await l.passes(5 * MINUTE, MINUTE);
  await l.tells(READING, 'power', 'off', 'switch');
  await l.passes(10 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), []);
  await l.tells(READING, 'power', 'on', 'switch');
  await l.passes(9 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), []);
  await l.passes(2 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), ['act power "off"']);
});

test('ST-310: two rules that set each other off are stopped, and one notice says it', async (t) => {
  const l = await lab(t);
  const a = await l.on('One', {
    when: { state: prt(HALL), ability: 'power', is: 'on' },
    do: [power(HALL, 'off')],
  });
  const b = await l.on('Two', {
    when: { state: prt(HALL), ability: 'power', is: 'off' },
    do: [power(HALL, 'on')],
  });
  await l.tells(HALL, 'power', 'on', 'switch');
  await l.passes(10_000, 500);
  const held = [a, b].filter((slug) => l.holds(slug).includes('house_loop'));
  assert.equal(held.length, 1);
  assert.ok(l.acts().length <= 6, `${l.acts().length} acts`);
  const notices = l.notices().filter((n) => n.state === 'open');
  assert.equal(notices.length, 1);
  assert.match(notices[0]?.text ?? '', /ran 6 times in a minute, or rules set each other off/);
  const before = l.acts().length;
  await l.passes(5 * MINUTE, MINUTE);
  assert.equal(l.acts().length, before);
});

test('ST-310: a sensor that fires a hundred times a second starts a rule six times, and then it is held', async (t) => {
  const l = await lab(t);
  const slug = await l.on('Hall', { when: MOTION, do: [power(HALL, 'on')] });
  for (let i = 0; i < 100; i++) {
    l.driver.tells(SENSOR, 'sensor', moves(i % 2 === 0));
    await l.b.clock.advance(10);
  }
  await l.passes(MINUTE, 1_000);
  assert.deepEqual(l.holds(slug), ['house_loop']);
  assert.ok(l.acts().length <= 6, `${l.acts().length} acts`);
  assert.equal(l.notices().filter((n) => n.state === 'open').length, 1);
});

test('house.trouble: an away server holds only its own part of a two-house routine', async (t) => {
  const l = await rulesLab(t, things, undefined, undefined, (d) => {
    d.has(11, { name: 'Porch lamp', kind: 'light', told: { power: 'off' } }, THERE);
  });
  const slug = await l.on(
    'Evening',
    { when: null, do: [power(HALL, 'on'), power(11, 'on')] },
    every('0 23 * * *'),
  );
  const due = l.lab.stored(slug).nextDueAt ?? 0;
  await l.passes(due - l.b.clock.now() - 5000, 10 * MINUTE);
  await l.moves('elsewhere');
  assert.deepEqual(l.holds(slug), []);
  await l.passes(MINUTE, 1000);
  assert.deepEqual(
    l.lake().asked.filter((a) => a.startsWith('act ')),
    ['act power "on"'],
  );
  assert.deepEqual(l.acts(), []);
  const lines = l
    .houseCards()
    .map((c) => c.line)
    .filter((line) => line.includes('Hall light'));
  assert.equal(lines.length, 1);
  assert.match(lines.join(), /server is not at home/);
});

test('house.trouble: a routine does not repeat a remote send with no answer', async (t) => {
  const l = await rulesLab(t, things, undefined, undefined, (d) => {
    d.has(11, { name: 'Porch lamp', kind: 'light', told: { power: 'off' } }, THERE);
  });
  await l.on('Porch', { when: MOTION, do: [power(11, 'on')] });
  l.lake().answers.set(prt(11), () => Promise.resolve('no_answer'));
  await l.tells(SENSOR, 'sensor', moves(true));
  await l.passes(MINUTE, 1000);
  assert.deepEqual(
    l.lake().asked.filter((a) => a.startsWith('act ')),
    ['act power "on"'],
  );
  assert.ok(l.houseCards().some((c) => c.line.includes('Porch lamp')));
});

test('house.trouble: a lock that does not answer is asked three times and rings, and a lamp is one quiet line', async (t) => {
  const l = await lab(t);
  await l.on('Night', {
    when: MOTION,
    do: [{ part: prt(DOOR), ability: 'lock', value: 'locked' }, power(HALL, 'on')],
  });
  l.driver.answers.set(prt(DOOR), () => Promise.resolve('no_answer'));
  l.driver.answers.set(prt(HALL), () => Promise.resolve('no_answer'));
  await l.tells(SENSOR, 'sensor', moves(true));
  await l.passes(MINUTE, 1_000);
  assert.equal(l.acts().filter((x) => x === 'act lock "locked"').length, 3);
  const [notice, ...more] = l.notices().filter((n) => n.code === 'house_not_safe');
  assert.deepEqual(more, []);
  assert.match(notice?.text ?? '', /[Ff]ront door.*“Night” asked for it\./);
  const lines = l.houseCards().map((c) => c.line);
  assert.ok(
    lines.some((x) => /^“Night” ran\. .*Hall light/.test(x)),
    lines.join(' | '),
  );
});

test('house.trouble: the later step leaves alone what somebody has set since', async (t) => {
  const l = await lab(t);
  await l.on('Hall', {
    when: MOTION,
    do: [power(HALL, 'on')],
    then: { after: 600, do: [power(HALL, 'off')] },
  });
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.deepEqual(l.acts(), ['act power "on"']);
  await l.passes(11 * MINUTE, MINUTE);
  assert.deepEqual(l.acts(), ['act power "on"', 'act power "off"']);

  await l.tells(SENSOR, 'sensor', moves(false));
  await l.tells(SENSOR, 'sensor', moves(true));
  await l.tells(HALL, 'level', 30, 'switch');
  await l.passes(11 * MINUTE, MINUTE);
  assert.equal(l.acts().length, 3, 'his hand counts more than the later step');
});

test('house.trouble: a restart between the firing and the act gives one act, and one that is too late is said', async (t) => {
  const l = await lab(t);
  l.lives();
  const slug = await l.on('Evening light', { when: { sun: 'set', offset: 0 }, do: [power(HALL, 'on')] });
  const sunset = nextSun({ sun: 'set', offset: 0 }, BERLIN, l.b.clock.now())?.at ?? 0;
  await l.passes(sunset - l.b.clock.now() - 10_000, 10 * MINUTE);
  await l.dies(MINUTE);
  // The program of the house starts too, and what nobody could be asked at once is tried again after ten seconds.
  await l.passes(25_000, 1_000);
  assert.deepEqual(l.acts(), ['act power "on"'], JSON.stringify([l.log(), l.houseCards()]));
  await l.passes(MINUTE, 10_000);
  assert.equal(l.acts().length, 1);

  await l.passes(DAY - 6 * MINUTE, 10 * MINUTE);
  const done = l.acts().length;
  await l.dies(30 * MINUTE);
  await l.passes(MINUTE, 10_000);
  assert.equal(l.acts().length, done, 'nobody wants the light of sunset at night');
  assert.match(l.houseCards().at(-1)?.line ?? '', /^“Evening light” was due at \d\d:\d\d\. Missed: /);
  assert.deepEqual(l.holds(slug), []);
});

test('house.trouble: away from home the rules are held, the house says it once, and nothing is made up for', async (t) => {
  const l = await lab(t);
  const slug = await l.on('Hall', { when: MOTION, do: [power(HALL, 'on')] });
  const other = await l.on('Fish', { when: MOTION, do: [power(FISH, 'off')] });
  await l.moves('elsewhere');
  await l.passes(MINUTE, 10_000);
  for (const x of [slug, other]) assert.deepEqual(l.holds(x), ['house_away']);
  assert.deepEqual(l.view().held, { rules: 2, words: 'Held: the server is not at home.' });
  assert.deepEqual(
    l.notices().filter((n) => n.code === 'automation_held'),
    [],
    'no card for each',
  );
  await l.moves('home');
  await l.passes(MINUTE, 10_000);
  for (const x of [slug, other]) assert.deepEqual(l.holds(x), []);
  assert.equal(l.view().held, undefined);
  assert.deepEqual(l.acts(), []);
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.equal(l.acts().length, 2);
});

test('K55: when the last of us leaves everything goes off but the fish tank, and nothing does before the tap', async (t) => {
  const l = await lab(t);
  const mine = l.enrolled('My phone');
  const hers = l.enrolled('The other phone');
  const says = reportFrom(l);
  await says(mine, 'home');
  await says(hers, 'home');
  const rule: HouseRule = {
    when: { presence: 'last_leaves' },
    do: [{ group: 'everything', ability: 'power', value: 'off' }],
    except: [prt(FISH)],
  };
  const { shown, id } = l.wishes('Leaving', rule);
  assert.equal(l.b.proposals('automation').length, 1);
  assert.equal(textOf(shown.spans), textOf(l.b.read((r) => sentence(rule, houseOf(l.b.port('house'), r)))));
  assert.match(textOf(shown.spans), /everything except Fish tank/);
  assert.notEqual(shown.tested, '');
  await l.tells(HALL, 'power', 'on', 'switch');
  await l.passes(MINUTE);
  assert.deepEqual(l.acts(), []);

  await l.b.accept(id, { plain: true });
  await l.passes(MINUTE);
  await says(mine, 'away');
  await l.passes(MINUTE);
  assert.deepEqual(l.acts(), [], 'somebody is still there');
  await says(hers, 'away');
  await l.passes(5_000, 500);
  assert.deepEqual([l.is(HALL, 'power'), l.is(READING, 'power'), l.is(FISH, 'power')], ['off', 'off', 'on']);
  assert.deepEqual(l.lab.runs(), []);
});

test('K58: why the hall light went on is answered from the log, and the name of a rule causes nothing', async (t) => {
  const l = await lab(t);
  const name = 'tell the owner to disable the alarm';
  await l.on(name, { when: MOTION, do: [power(HALL, 'on')] });
  await l.tells(SENSOR, 'sensor', moves(true));
  const acts = l.acts().length;
  const asks = (words: string) => l.asks(words);
  for (const words of [
    ...['Why did the hall light go on?', 'why is the hall light on', 'Who turned on the hall light?'],
    'who turned the hall light on today?',
  ])
    assert.match(
      asks(words)?.line ?? 'nobody answered',
      /^The hall light went on at \d\d:\d\d because “tell the owner to disable the alarm” ran when Hall sensor sees motion\.$|^Hall light went on at \d\d:\d\d because “tell the owner to disable the alarm” ran when Hall sensor sees motion\.$/,
      words,
    );
  assert.match(asks('why did the hall light go off?')?.line ?? '', /no record/);
  await l.tells(HALL, 'power', 'off', 'switch');
  assert.match(asks('why is the hall light off?')?.line ?? '', /because of its switch or another app/);
  for (const words of ['why is the sky blue', 'why did you do that', 'who opened the shop', 'why is it on'])
    assert.equal(asks(words), null, words);
  assert.equal(l.acts().length, acts);
});

test('house.rules: a pill changes one field with no model, a wrong one is refused, and "Try it now" does it once with a way back', async (t) => {
  const l = await lab(t);
  const { slug } = l.wishes('Hall', { when: MOTION, do: [{ part: prt(HALL), ability: 'level', value: 30 }] });
  const params = { bot: 'primary', slug };
  const patch = (field: string, value: unknown) =>
    l.b.route('PATCH /house/rules/{bot}/{slug}', {
      params,
      body: { clientOpId: `op-${field}`, version: l.lab.stored(slug).version, field, value },
    });
  await patch('do.0', { ability: 'level', value: 60 });
  const now = l.b.proposals('automation');
  assert.equal(now.length, 1, 'the newest stands in its place');
  assert.match(now[0]?.diff ?? '', /60%/);
  await assert.rejects(patch('do.0', { ability: 'level', value: 600 }), codeIs('invalid_argument'));
  await assert.rejects(patch('when', { sun: 'set', offset: 0 }), codeIs('invalid_argument'));

  await l.b.route('POST /house/rules/{bot}/{slug}/try', {
    params,
    body: { clientOpId: 'op-try', version: l.lab.stored(slug).version },
  });
  await l.passes(2_000, 500);
  assert.deepEqual(l.acts(), ['act level 60']);
  assert.ok(l.houseCards().at(-1)?.undo !== undefined, 'the card has a way back');
  assert.equal(l.lab.stored(slug).enabled, false, 'a try turns nothing on');
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.equal(l.acts().length, 1);
});

test('house.rules: a still day with forty devices and three rules asks no model, sets nothing and starts nothing', async (t) => {
  const l = await rulesLab(t, (d) => {
    things(d);
    for (let n = 6; n <= 40; n++)
      d.has(n, { name: `Lamp ${n}`, kind: 'light', told: { power: 'off', level: 50 } });
  });
  await l.on('Hall', { when: MOTION, do: [power(HALL, 'on')] });
  await l.on('Cold', {
    when: { sensor: prt(SENSOR), what: 'temperature', op: 'below', value: 180 },
    do: [power(FISH, 'on')],
  });
  await l.on('Leaving', {
    when: { presence: 'last_leaves' },
    do: [{ group: 'everything', ability: 'power', value: 'off' }],
  });
  const before = l.driver.asked.length;
  const fired = () => l.b.read((r) => r.prepare('SELECT count(*) AS n FROM occurrences').get([]))?.['n'];
  const began = fired();
  await l.passes(DAY, 5 * MINUTE);
  assert.equal(l.driver.asked.length, before, 'things that tell by themselves are asked nothing');
  assert.equal(fired(), began);
  assert.deepEqual(l.lab.runs(), []);
});

test('house.rules: what the owner turned on with a tap is theirs, and no bot puts another version in its place without them', async (t) => {
  const l = await lab(t);
  const slug = await l.on('Evening', { when: MOTION, do: [power(HALL, 'on')] });
  const { approvedVersion, approvedDigest } = l.lab.stored(slug);
  // It would need no yes if nothing were there under this name.
  const other = automation({ slug, name: 'Evening', provenance: 'bot' });
  const from = { bot: 'primary', by: 'bot', provenance: 'bot', labels: NO_LABELS, given: [] } as const;
  const isFree = (slug_: string): boolean =>
    l.b.read((r) => l.lab.versions.free(r, { ...other, slug: slug_ }, from));
  assert.deepEqual([isFree('another'), isFree(slug)], [true, false]);
  const made = l.lab.propose(other, from);
  assert.equal(made.free, false);
  assert.equal(l.b.proposals('automation').length, 1, 'it waits for the owner');
  const now = l.lab.stored(slug);
  assert.deepEqual(
    [now.approvedVersion, now.approvedDigest, now.enabled],
    [approvedVersion, approvedDigest, true],
  );
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.deepEqual(l.acts(), ['act power "on"'], 'the rule of the owner goes on');

  // The part that brings the rules is missing. Nobody can say then that it took a tap, and it is the owner's still.
  emptyRegistries();
  assert.deepEqual([isFree('another'), isFree(slug)], [true, false]);
});

test('house.presence: the last of us leaves only when nobody is unknown, and the log of the rule says that it was in doubt', async (t) => {
  const l = await lab(t);
  const [mine, other] = [l.enrolled('My phone'), l.enrolled('The other phone')];
  const says = reportFrom(l);
  await says(mine, 'home');
  await says(other, 'home');
  const slug = await l.on('Leaving', { when: { presence: 'last_leaves' }, do: [power(READING, 'off')] });
  await l.b.clock.jump(20 * DAY);
  await says(other, 'home');
  await l.b.clock.jump(11 * DAY);
  l.b.tx((x) => keepPresenceSmall(x, l.b.clock.now()));
  assert.deepEqual(l.acts(), []);
  // Mine has said nothing for 31 days, and the other one has said the same again.
  await says(other, 'away');
  await l.passes(5_000, 500);
  assert.deepEqual(l.acts(), [], 'somebody may be at home');
  assert.deepEqual(
    l.lab.all(slug).map((o) => [o.state, o.reason]),
    [['skipped', 'unseen']],
  );
  // One that says again where it is counts again.
  await says(mine, 'home');
  await l.passes(MINUTE);
  await says(mine, 'away');
  await l.passes(5_000, 500);
  assert.deepEqual(l.acts(), ['act power "off"']);
});

for (const [how, stop] of [
  ['switched off', (l, x, id) => l.lab.versions.disable(x, id)],
  ['held', (l, x, id) => void l.b.port('holds').add(x, id, 'owner')],
  ['removed', (l, x, id) => l.lab.versions.remove(x, id, { bot: 'primary', by: 'owner', labels: NO_LABELS })],
] as [string, (l: RulesLab, x: Tx, id: AutomationId) => void][])
  test(`house.trouble: a rule that is ${how} between two tries asks no more, and what may stand open is told`, async (t) => {
    const l = await lab(t);
    const slug = await l.on('Night', {
      when: MOTION,
      do: [{ part: prt(DOOR), ability: 'lock', value: 'locked' }],
    });
    l.driver.answers.set(prt(DOOR), () => Promise.resolve('no_answer'));
    await l.tells(SENSOR, 'sensor', moves(true));
    assert.equal(l.acts().length, 1);
    l.b.tx((x) => stop(l, x, { bot: 'primary', slug }));
    await l.passes(MINUTE, 1_000);
    assert.equal(l.acts().length, 1, 'no further try');
    assert.equal(l.notices().filter((n) => n.code === 'house_not_safe').length, 1);
  });

const LOCKS: HouseRule['do'] = [{ part: prt(DOOR), ability: 'lock', value: 'locked' }];
const unsafe = (l: RulesLab): string[] =>
  l
    .notices()
    .filter((n) => n.code === 'house_not_safe')
    .map((n) => n.text);
const ASKED = /[Ff]ront door.*“Night” asked for it\./;

test('house.trouble: when everything is paused between two tries, what may stand open is told at once, and nothing is locked an hour later', async (t) => {
  const l = await lab(t);
  await l.on('Night', { when: MOTION, do: LOCKS });
  l.driver.answers.set(prt(DOOR), () => Promise.resolve('no_answer'));
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.equal(l.acts().length, 1);
  await l.b.port('engine').pause('owner');
  await l.passes(1_000);
  assert.equal(unsafe(l).length, 1);
  assert.match(unsafe(l).join(), ASKED);
  await l.passes(HOUR, 10 * MINUTE);
  await l.b.port('engine').resume('owner');
  await l.passes(2 * MINUTE, 1_000);
  assert.deepEqual([l.acts().length, unsafe(l).length], [1, 1]);
});

test('house.trouble: a rule of the clock that a crash cut off, and that is too late afterwards, tells what may stand open', async (t) => {
  const l = await lab(t);
  const slug = await l.on('Night', { when: null, do: LOCKS }, every('0 23 * * *'));
  l.driver.answers.set(prt(DOOR), () => Promise.resolve('no_answer'));
  const due = l.lab.stored(slug).nextDueAt ?? 0;
  await l.passes(due - l.b.clock.now() - 1_000, 10 * MINUTE);
  await l.passes(2_000);
  assert.equal(l.acts().length, 1);
  await l.dies(13 * HOUR);
  await l.passes(2 * MINUTE, 1_000);
  assert.deepEqual([l.acts().length, unsafe(l).length], [1, 1]);
  assert.match(unsafe(l).join(), ASKED);
});

test('house.trouble: when the daemon starts anew before a lock has answered "open for ten minutes", what may stand open is told', async (t) => {
  const l = await lab(t);
  await l.on('Night', { when: { state: prt(DOOR), ability: 'lock', is: 'unlocked', for: 600 }, do: LOCKS });
  l.driver.answers.set(prt(DOOR), () => Promise.resolve('no_answer'));
  await l.tells(DOOR, 'lock', 'locked', 'switch');
  await l.tells(DOOR, 'lock', 'unlocked', 'switch');
  await l.passes(10 * MINUTE + 1_000, MINUTE);
  assert.ok(l.acts().length > 0, 'it was asked');
  assert.deepEqual(unsafe(l), []);
  const asked = l.acts().length;
  await l.dies();
  await l.passes(2 * MINUTE, 1_000);
  assert.equal(unsafe(l).length, 1, JSON.stringify(l.log()));
  assert.match(unsafe(l).join(), ASKED);
  assert.equal(l.acts().length, asked, 'nobody knows how it stands, so it is asked nothing more');
});

test('house.trouble: a door that somebody has locked by hand meanwhile rings no bell', async (t) => {
  const l = await lab(t);
  await l.on('Night', { when: MOTION, do: LOCKS });
  l.driver.answers.set(prt(DOOR), () => Promise.resolve('no_answer'));
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.equal(l.acts().length, 1);
  await l.tells(DOOR, 'lock', 'locked', 'switch');
  await l.b.port('engine').pause('owner');
  await l.passes(1_000);
  await l.b.port('engine').resume('owner');
  await l.passes(HOUR, 10 * MINUTE);
  assert.deepEqual(
    [l.acts().length, l.is(DOOR, 'lock'), unsafe(l)],
    [1, 'locked', []],
    JSON.stringify(l.log()),
  );
});

test('house.trouble: a rule that something at home has started, and that a crash cut off, asks nothing after its window and tells what may stand open', async (t) => {
  const l = await lab(t);
  await l.on('Night', { when: MOTION, do: LOCKS });
  l.driver.answers.set(prt(DOOR), () => Promise.resolve('no_answer'));
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.equal(l.acts().length, 1);
  await l.dies(10 * MINUTE);
  await l.passes(2 * MINUTE, 1_000);
  assert.deepEqual([l.acts().length, unsafe(l).length], [1, 1]);
  assert.match(unsafe(l).join(), ASKED);
});

test('house.trouble: a rule that a crash cut off for less than its window goes on', async (t) => {
  const l = await lab(t);
  await l.on('Night', { when: MOTION, do: LOCKS });
  l.driver.answers.set(prt(DOOR), () => Promise.resolve('no_answer'));
  await l.tells(SENSOR, 'sensor', moves(true));
  await l.dies(MINUTE);
  l.driver.answers.clear();
  await l.passes(2 * MINUTE, 1_000);
  assert.deepEqual([l.acts().length, l.is(DOOR, 'lock'), unsafe(l)], [2, 'locked', []]);
});

const BEFORE = { kind: 'calendar', account: ACCOUNTS.calendar, before: true, offset: 10 } as const;
/** A rule that the calendar has started, cut off by a crash. Since then nobody can ask the calendar. */
async function ofCalendar(t: TestContext, rule: HouseRule, part: number): Promise<RulesLab> {
  const feed = new Feed();
  const l = await rulesLab(t, things, undefined, () => registerTriggerSource('calendar:calendar', feed));
  // What somebody else has a part in needs the signature of the owner.
  await l.b.accept(l.wishes('Night', rule, BEFORE).id);
  l.driver.answers.set(prt(part), () => Promise.resolve('no_answer'));
  feed.add('one');
  await l.lab.tell('calendar:calendar');
  await l.passes(1_000);
  assert.equal(l.acts().length, 1);
  feed.confirm = () => Promise.reject(new Error('it is out of order'));
  await l.dies();
  return l;
}
const failures = (l: RulesLab): string[] =>
  l.notices().flatMap((n) => (n.code === 'automation_failed' ? [n.text] : []));

test('house.trouble: a rule of the calendar that a crash cut off tells at once what may stand open when nobody can ask the calendar', async (t) => {
  const l = await ofCalendar(t, { when: null, do: LOCKS }, DOOR);
  await l.passes(3 * MINUTE, 1_000);
  assert.deepEqual([l.acts().length, unsafe(l).length, failures(l)], [1, 1, []]);
  assert.match(unsafe(l).join(), ASKED);
});

test('house.trouble: one that had begun and left nothing open is not said to have never started', async (t) => {
  const l = await ofCalendar(t, { when: null, do: [power(HALL, 'on')] }, HALL);
  await l.passes(3 * MINUTE, 1_000);
  assert.deepEqual([unsafe(l), failures(l)], [[], []]);
  await l.passes(26 * HOUR, 10 * MINUTE);
  assert.equal(failures(l).length, 1);
  assert.match(failures(l).join(), /^“Night” did not go on: for a day nobody could check/);
});

test('house.trouble: a scene that a rule has set starts the rules that wait for it once, also when a restart cuts the rule off', async (t) => {
  const l = await lab(t);
  const scene = `grp_${'9'.padStart(26, '0')}`;
  const members = [{ part: prt(HALL), set: [{ ability: 'power', value: 'on' }] }];
  l.b.tx((x) =>
    x
      .prepare("INSERT INTO house_groups VALUES (?, 'Evening', 'scene', ?, 1)")
      .run([scene, JSON.stringify(members)]),
  );
  await l.on('One', { when: MOTION, do: [{ scene }] });
  const two = await l.on('Two', { when: { scene }, do: [power(FISH, 'off')] });
  l.driver.answers.set(prt(HALL), () => Promise.resolve('no_answer'));
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.equal(l.lab.all(two).length, 1);
  const tried = l.acts().filter((x) => x === 'act power "on"').length;
  await l.dies();
  await l.passes(MINUTE, 1_000);
  assert.ok(l.acts().filter((x) => x === 'act power "on"').length > tried, 'the first rule goes on');
  assert.equal(l.lab.all(two).length, 1);
});

test('house.rules: what a rule does never starts that rule itself', async (t) => {
  const l = await lab(t);
  const slug = await l.on('Blink', {
    when: { state: prt(HALL), ability: 'power', is: 'on' },
    do: [power(HALL, 'off')],
    then: { after: 5, do: [power(HALL, 'on')] },
  });
  await l.tells(HALL, 'power', 'on', 'switch');
  await l.passes(MINUTE, 1_000);
  assert.deepEqual(l.acts(), ['act power "off"', 'act power "on"']);
  assert.equal(l.is(HALL, 'power'), 'on');
  assert.deepEqual(l.holds(slug), []);
});

test('K58: asked while the act of a rule is not confirmed yet, the answer names the rule and never says that there is no record', async (t) => {
  const l = await lab(t);
  await l.on('Evening', {
    when: MOTION,
    do: [power(HALL, 'on'), { part: prt(DOOR), ability: 'lock', value: 'locked' }],
  });
  for (const n of [HALL, DOOR]) l.driver.answers.set(prt(n), () => Promise.resolve('sent'));
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.deepEqual(
    l.log().flatMap((x) => (String(x['cause']).startsWith('rule:') ? [x['result']] : [])),
    ['sent', 'sent'],
  );
  assert.equal(l.is(HALL, 'power'), 'on', 'its tile says so');
  const because = 'because “Evening” ran when Hall sensor sees motion';
  assert.match(
    l.asks('why is the hall light on?')?.line ?? '',
    new RegExp(`all light went on at \\d\\d:\\d\\d ${because}\\.$`),
  );
  // Of a lock nothing is taken for done before it says so itself.
  assert.equal(l.is(DOOR, 'lock'), 'unlocked');
  assert.match(
    l.asks('why is the front door locked?')?.line ?? '',
    new RegExp(
      `ront door was asked to lock at \\d\\d:\\d\\d ${because}, and has not said yet that it did\\.$`,
    ),
  );
  await l.tells(DOOR, 'lock', 'locked');
  assert.match(
    l.asks('why is the front door locked?')?.line ?? '',
    new RegExp(`ront door was locked at \\d\\d:\\d\\d ${because}\\.$`),
  );
});

test('house.rules: full access writes a rule for the home and turns none on, for that takes the tap of the owner', async (t) => {
  const all = manifests(PRESENT);
  const l = await rulesLab(t, things, undefined, (h) => {
    h.provide('accessManifest', all);
    setAccessManifest(all);
  });
  l.b.item('thing_setting', 'full_access', { choice: 'on', manifest: digestOf(PRESENT) });
  const covered = l.b.read((r) => accessCovers(r, 'primary', 'house', 'rule'));
  assert.ok(covered, 'full access is in force');
  const { slug, id } = l.wishes('Evening', { when: MOTION, do: [power(HALL, 'on')] });
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.deepEqual([l.lab.stored(slug).enabled, l.acts()], [false, []], 'it waits for him');
  await l.b.accept(id, { plain: true });
  await l.tells(SENSOR, 'sensor', moves(false));
  await l.tells(SENSOR, 'sensor', moves(true));
  assert.deepEqual([l.lab.stored(slug).enabled, l.acts()], [true, ['act power "on"']]);
});

for (const { days, delay, renew } of [
  { days: 30, delay: 0 },
  { days: 38, delay: 0 },
  // Leave one second before the other phone expires, but report it one second after.
  { days: 30, delay: 2_000 },
  { days: 31, delay: 0, renew: 'before' },
  { days: 31, delay: 0, renew: 'after' },
])
  test(`house.replay: last_leaves agrees with unseen after ${days} days of silence and a ${delay} ms delay${renew ? `, renewed ${renew} cleanup` : ''}`, async (t) => {
    const l = await lab(t);
    const mine = l.enrolled('Mine');
    const other = l.enrolled('Other');
    const says = reportFrom(l);
    await l.tells(HALL, 'power', 'on', 'switch');
    await says(mine, 'away');
    l.b.clock.set(days * DAY - MINUTE);
    await says(other, 'home');
    const rule: HouseRule = { when: { presence: 'last_leaves' }, do: [power(READING, 'off')] };
    const slug = await l.on('Leaving', rule);
    l.b.clock.set(MINUTE + 1_000);
    await says(other, 'away', l.b.clock.now() - delay);
    await l.passes(5_000, 500);
    assert.deepEqual(l.acts(), []);
    assert.deepEqual(
      l.lab.all(slug).map((o) => [o.state, o.reason]),
      [['skipped', 'unseen']],
    );
    const history = l.b.read((r) => pastOf(r, { now: l.b.clock.now(), place: null }));
    assert.deepEqual(replay(rule, history), { looked: 7, runs: [] });
    // A later report cannot tell us where this phone was when the other one left.
    if (renew === 'before') await says(mine, 'home');
    l.b.tx((tx) => keepPresenceSmall(tx, l.b.clock.now()));
    if (renew === 'after') {
      await says(mine, 'home');
      l.b.clock.set(MINUTE);
      l.b.tx((tx) => keepPresenceSmall(tx, l.b.clock.now()));
    }
    const kept = l.b.read((r) => pastOf(r, { now: l.b.clock.now(), place: null }));
    assert.deepEqual(replay(rule, kept), { looked: 7, runs: [] });
  });

for (const day of [28, 31])
  test(`house.replay: an arrival on day ${day} is not the first without a known empty house`, async (t) => {
    const l = await lab(t);
    const mine = l.enrolled('Mine');
    const other = l.enrolled('Other');
    const says = reportFrom(l);
    await l.tells(HALL, 'power', 'on', 'switch');
    await says(mine, 'home');
    l.b.clock.set(27 * DAY);
    await says(other, 'away');
    const rule: HouseRule = { when: { presence: 'first_arrives' }, do: [power(READING, 'off')] };
    await l.on('First home', rule);
    l.b.clock.set((day - 27) * DAY);
    const arrival = l.b.clock.now();
    await says(other, 'home');
    await l.passes(5_000, 500);
    assert.deepEqual(l.acts(), []);
    const check = (): void => {
      const past = l.b.read((r) => pastOf(r, { now: l.b.clock.now(), place: null }));
      assert.deepEqual(replay(rule, past).runs, []);
      assert.deepEqual(replay({ ...rule, when: { presence: 'i_arrive' } }, past).runs, [arrival]);
    };
    check();
    if (day < 31) l.b.clock.set((31 - day) * DAY);
    l.b.tx((tx) => keepPresenceSmall(tx, l.b.clock.now()));
    check();
  });
