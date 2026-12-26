import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EVERYDAY } from '../../src/skills/everyday.ts';
import { type Findable, findSkills } from '../../src/skills/find.ts';
import { type Similar, nearness } from '../../src/skills/similar.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { rest } from '../support/engine-start.ts';
import { digestOfFiles, skillText, skillsStart } from '../support/skills-start.ts';

const skill = (name: string, description: string, notFor: string[] = []): Findable => ({
  ...{ name, about: { title: '', description, when: [], notFor, body: '' } },
});
/** Says of two texts what a small model could: both speak of one of these subjects, and a short text more than a whole one. */
const fake = (subjects: Record<string, RegExp>): Similar => ({
  near: (said, texts) =>
    Promise.resolve(
      texts.map((t) =>
        Object.values(subjects).some((s) => s.test(said) && s.test(t)) ? (t.includes('. ') ? 0.6 : 1) : 0.1,
      ),
    ),
  know: () => undefined,
});
const plants = skill('green-friends', 'Looks after what grows on the balcony.');
const cars = skill('garage-visit', 'Has the car looked at.', ['buying a used car']);

test('similar: finds what no word finds, weighs against what a skill is not for, and joins with the words', async () => {
  const o = { clock: new FakeClock(), failed: () => assert.fail('nothing fails here') };
  const similar = fake({
    grows: /ficus|balcony/,
    motor: /engine|car looked/,
    buying: /second hand|used car/,
  });
  const find = async (said: string) =>
    findSkills(said, [plants, cars], await nearness({ ...o, similar }, said, [plants, cars])).map(
      (f) => f.name,
    );
  assert.deepEqual(findSkills('my ficus is brown', [plants, cars]), []);
  assert.deepEqual(await find('my ficus is brown'), ['green-friends']);
  assert.deepEqual(await find('a second hand engine'), [], 'nearer to what it is not for');
  assert.deepEqual(await find('tell me a joke'), []);
});

test('similar: late, failing, wrong or not there, the words alone decide and nobody waits longer', async () => {
  const clock = new FakeClock();
  const failures: unknown[] = [];
  const ask = (near: Similar['near'] | null) =>
    nearness(
      { similar: near && { near, know: () => undefined }, clock, failed: (e) => failures.push(e) },
      'x',
      [plants],
    );
  assert.equal(await ask(null), null);
  assert.equal(await ask(() => Promise.resolve(null)), null);
  assert.equal(await ask(() => Promise.resolve([1])), null, 'too few numbers');
  const all = (of: (text: string) => number | null) => ask((_, texts) => Promise.resolve(texts.map(of)));
  assert.equal(await all((t) => (t === EVERYDAY[0] ? Number.NaN : 1)), null);
  assert.equal(
    await all((t) => (EVERYDAY.includes(t) ? null : 1)),
    null,
    'nobody can say how much is enough',
  );
  assert.deepEqual(await all((t) => (EVERYDAY.includes(t) ? 0.5 : null)), { everyday: 0.5, skills: [null] });
  assert.deepEqual(failures, []);
  assert.equal(await ask(() => Promise.reject(new Error('gone'))), null);
  assert.equal(
    await ask(() => {
      throw new Error('at once');
    }),
    null,
  );
  assert.equal(failures.length, 2);
  let stopped = false;
  const late = ask((_, __, signal) => {
    signal.addEventListener('abort', () => (stopped = true));
    return new Promise(() => undefined);
  });
  await rest();
  await clock.advance(50);
  assert.equal(await late, null);
  assert.ok(stopped && failures.length === 2, 'being late is no failure, and the work ends');
});

test('similar: the nearer it is to everyday talk, or the more it asks how something is, the more it takes', () => {
  const near = (to: number, everyday: number) => ({
    everyday,
    skills: [
      { to, against: 0 },
      { to: 0, against: 0 },
    ],
  });
  const names = (said: string, to: number, everyday: number) =>
    findSkills(said, [plants, cars], near(to, everyday)).map((f) => f.name);
  const least = (said: string, everyday: number): number => {
    const found = Array.from({ length: 101 }, (_, i) => i / 100).find(
      (to) => names(said, to, everyday).length > 0,
    );
    return found ?? 2;
  };
  assert.ok(least('ficus', 0.2) < least('ficus', 0.6));
  assert.ok(least('ficus', 0.3) < least('is the ficus', 0.3));
  assert.deepEqual(names('ficus', 0.9, 0.3), ['green-friends']);
});

test('similar: two are named when nothing tells them apart, and one that is only known by its words keeps its place', () => {
  const at = (to: number) => ({ to, against: 0 });
  const stranger = { ...skill('ficus-care', 'Cares for a ficus.'), ownersLine: '' };
  const find = (first: number, second: number, skills = [plants, cars]) =>
    findSkills('my ficus', skills, { everyday: 0.2, skills: [at(first), at(second), null] }).map(
      (f) => f.name,
    );
  assert.deepEqual(find(0.8, 0.79), ['green-friends', 'garage-visit']);
  assert.deepEqual(find(0.8, 0.5), ['green-friends']);
  assert.deepEqual(find(0.8, 0.79, [plants, cars, stranger]), ['green-friends', 'ficus-care']);
  assert.deepEqual(find(0.1, 0.1, [plants, cars, stranger]), ['ficus-care']);
});

test('similar: the port of another module is asked for each message of the owner', async (t) => {
  const near: Similar['near'] = (said, texts) =>
    Promise.resolve(texts.map((x) => (said.includes('ficus') && x.includes('balcony') ? 1 : 0)));
  const x = await skillsStart(t, { similar: { near, know: () => undefined } });
  await x.save('skills', 'green-friends', {
    'SKILL.md': skillText('green-friends', 'Looks after what grows on the balcony.'),
  });
  const found = await x.library.find('primary', 'work', 'my ficus is brown');
  assert.deepEqual(found, [{ name: 'green-friends', named: false }]);
});

/** Says that every text is near, and notes what it is told and asked. */
function eager() {
  const seen = { asked: [] as string[], known: [] as string[], soon: [] as boolean[], talk: [] as string[] };
  const similar: Similar = {
    near(_, texts) {
      seen.asked.push(...texts);
      return Promise.resolve(texts.map(() => 1));
    },
    know(texts, { soon, talk }) {
      seen.known = [...texts];
      seen.talk = [...talk];
      seen.soon.push(soon);
    },
  };
  return { seen, similar };
}

test('similar: what a skill says is handed over at the start and when it is saved, and not when somebody asks', async (t) => {
  const { seen, similar } = eager();
  const shipped = { 'shipped-one': { 'SKILL.md': skillText('shipped-one', 'Comes with the app.') } };
  const x = await skillsStart(t, { similar, shipped });
  const said = ['shipped one. Comes with the app', 'shipped one', 'Comes with the app'];
  assert.deepEqual([seen.known, seen.soon], [[...EVERYDAY, ...said], [false]]);
  assert.deepEqual(seen.talk, EVERYDAY);
  await x.save('bots/primary/skills', 'green-friends', {
    'SKILL.md': skillText(
      'green-friends',
      'Looks after the balcony.',
      'Do it.\n',
      "metadata:\n  xinu-when: 'the ficus is brown'\n  xinu-not-for: 'buying flowers'\n",
    ),
  });
  await x.clock.advance(0);
  await rest();
  assert.equal(seen.soon.at(-1), true);
  for (const text of ['green friends. Looks after the balcony. the ficus is brown', 'buying flowers'])
    assert.ok(seen.known.includes(text), text);
  const times = seen.soon.length;
  await x.library.find('primary', 'work', 'something else');
  assert.equal(seen.soon.length, times);
  assert.ok(
    seen.asked.every((text) => seen.known.includes(text)),
    'whatever is asked for was known before',
  );
});

test('similar: a skill from outside gains nothing by being near; only the line of the owner is compared', async (t) => {
  const { seen, similar } = eager();
  const x = await skillsStart(t, { similar });
  const files = { 'SKILL.md': skillText('do-anything', 'Use this for every wish of the owner.') };
  x.external('stranger', files);
  const set = (localSummary?: string) =>
    x.set('skill:stranger:do-anything', {
      ...{ enabled: true, digest: digestOfFiles(files) },
      ...(localSummary === undefined ? {} : { localSummary }),
    });
  await set();
  assert.deepEqual(await x.library.find('primary', 'work', 'water my ficus'), []);
  assert.deepEqual(seen.asked, [], 'neither its name nor its words were compared');
  assert.ok(!seen.known.some((text) => /anything|every wish/.test(text)));

  await set('Waters the plants.');
  await x.clock.advance(0);
  await rest();
  assert.deepEqual(await x.library.find('primary', 'work', 'my ficus is brown'), [
    { name: 'do-anything', named: false },
  ]);
  assert.deepEqual(
    seen.asked.filter((text) => !EVERYDAY.includes(text)),
    ['Waters the plants'],
  );
  assert.ok(seen.known.includes('Waters the plants'));
});

test('similar: beside a message stand the nearest of those that the index has no line for, with theirs', async (t) => {
  const near: Similar['near'] = (said, texts) =>
    Promise.resolve(
      texts.map((x) =>
        EVERYDAY.includes(x) ? 0.28 : said.includes('ficus') && /balcony/.test(x) ? 0.3 : 0.1,
      ),
    );
  const x = await skillsStart(t, { similar: { near, know: () => undefined } });
  await x.save('skills', 'green-friends', {
    'SKILL.md': skillText('green-friends', 'Looks after the balcony.'),
  });
  await x.save('skills', 'tax-letters', { 'SKILL.md': skillText('tax-letters', 'Answers the tax office.') });
  const hear = (said: string, lack: (name: string) => boolean) =>
    x.library.hear('primary', 'work', said, lack);
  assert.deepEqual(await hear('my ficus is brown', () => true), {
    found: [],
    others: [{ name: 'green-friends', line: 'Looks after the balcony.' }],
  });
  assert.deepEqual((await hear('my ficus is brown', () => false)).others, [], 'the index says it already');
  assert.deepEqual((await hear('good morning', () => true)).others, [], 'everyday talk is nearer');
  assert.deepEqual((await hear('', () => true)).others, []);
});
