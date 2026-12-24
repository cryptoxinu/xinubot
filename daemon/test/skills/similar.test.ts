import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Findable } from '../../src/skills/find.ts';
import { findSkills } from '../../src/skills/find.ts';
import { type Similar, nearness } from '../../src/skills/similar.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { rest } from '../support/engine-start.ts';
import { skillText, skillsStart } from '../support/skills-start.ts';

const skill = (name: string, description: string, notFor: string[] = []): Findable => ({
  ...{ name, about: { title: '', description, when: [], notFor, body: '' } },
});
/** Says of two texts what a small model could: both speak of one of these subjects. */
const fake = (subjects: Record<string, RegExp>): Similar => ({
  near: (said, texts) =>
    Promise.resolve(
      texts.map((t) => (Object.values(subjects).some((s) => s.test(said) && s.test(t)) ? 0.9 : 0.1)),
    ),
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
  assert.deepEqual(await find('a second hand engine'), [], 'as near to what it is not for');
  assert.deepEqual(await find('tell me a joke'), []);
});

test('similar: late, failing, wrong or not there, the words alone decide and nobody waits longer', async () => {
  const clock = new FakeClock();
  const failures: unknown[] = [];
  const ask = (near: Similar['near'] | null) =>
    nearness({ similar: near && { near }, clock, failed: (e) => failures.push(e) }, 'x', [plants]);
  assert.equal(await ask(null), null);
  assert.equal(await ask(() => Promise.resolve(null)), null);
  assert.equal(await ask(() => Promise.resolve([1])), null, 'too few numbers');
  assert.equal(await ask(() => Promise.resolve([1, Number.NaN])), null);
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

test('similar: the port of another module is asked for each message of the owner', async (t) => {
  const near: Similar['near'] = (said, texts) =>
    Promise.resolve(texts.map((x) => (said.includes('ficus') && x.includes('balcony') ? 1 : 0)));
  const x = await skillsStart(t, { similar: { near } });
  await x.save('skills', 'green-friends', {
    'SKILL.md': skillText('green-friends', 'Looks after what grows on the balcony.'),
  });
  const found = await x.library.find('primary', 'work', 'my ficus is brown');
  assert.deepEqual(found, [{ name: 'green-friends', named: false }]);
});
