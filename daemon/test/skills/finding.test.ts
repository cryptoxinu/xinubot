import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { builtinSkills } from '../../src/skills/disk-source.ts';
import { type Findable, findSkills, isMisspelt, stem } from '../../src/skills/find.ts';

const FILES = join(import.meta.dirname, '../fixtures/skills');
const read = <T>(file: string): T => JSON.parse(readFileSync(join(FILES, file), 'utf8')) as T;
type Said = { say: string; find: string | null };
type Taught = Record<'name' | 'title' | 'description' | 'when' | 'body', string>;

const taught = read<Taught[]>('taught.json').map(({ name, title, description, when, body }): Findable => ({
  ...{ name, about: { title, description, when: [when], notFor: [], body } },
}));
const skills: Findable[] = [...taught, ...(await builtinSkills().list())];

function measured(file: string) {
  const all = read<Said[]>(file);
  const results = all.map((s) => ({ ...s, got: findSkills(s.say, skills).map((f) => f.name) }));
  const meant = results.filter((r) => r.find !== null);
  const none = results.filter((r) => r.find === null);
  return {
    ...{ all: all.length, meant: meant.length, none: none.length },
    named: meant.filter((r) => r.got.includes(r.find ?? '')).length,
    first: meant.filter((r) => r.got[0] === r.find).length,
    wrong: meant.filter((r) => r.got.length > 0 && !r.got.includes(r.find ?? '')).length,
    quiet: none.filter((r) => r.got.length === 0).length,
  };
}

test('finding: the skill that is meant, by words that are not its own, misspelt, short and dictated', () => {
  const [tuned, held] = [measured('tuned.json'), measured('held-out.json')];
  assert.ok(held.all >= 60);
  for (const [name, m] of Object.entries({ tuned, held }))
    console.log(
      `finding, ${name}: ${m.named} of ${m.meant} named (${m.first} first), ${m.wrong} another one; ` +
        `quiet in ${m.quiet} of ${m.none} where none is meant`,
    );
  // The held-out sentences were written before the rules, and the rules were not changed after they were first tried.
  assert.ok(held.named / held.meant >= 0.85, `${held.named} of ${held.meant}`);
  assert.ok(held.quiet / held.none >= 0.9, `${held.quiet} of ${held.none}`);
  assert.ok(held.wrong <= 2);
  assert.ok(tuned.named / tuned.meant >= 0.95 && tuned.quiet / tuned.none >= 0.9);
});

test('finding: a name that the owner writes is certain, and "not this" is kept', () => {
  assert.deepEqual(findSkills('run rental-cars for friday', skills), [{ name: 'rental-cars', named: true }]);
  assert.deepEqual(findSkills('/flat-hunt', skills), [{ name: 'flat-hunt', named: true }]);
  const about = { title: 'Digest', description: 'The digest.', when: ['the morning digest'], body: '' };
  const digest = [{ name: 'digest', about: { ...about, notFor: ['digest of the book I read'] } }];
  assert.equal(findSkills('/digest', digest)[0]?.named, true);
  assert.equal(findSkills('digest please', digest)[0]?.named, false);
  assert.deepEqual(findSkills('a digest of that book I read', digest), []);
});

test('finding: words, endings and slips', () => {
  for (const [a, b] of [
    ...[
      ['prices', 'price'],
      ['comparing', 'compare'],
      ['stopped', 'stop'],
      ['bodies', 'body'],
      ['boxes', 'box'],
    ],
  ] as const)
    assert.equal(stem(a), stem(b), a);
  for (const [a, b] of [
    ['restuarant', 'restaurant'],
    ['invoce', 'invoice'],
    ['rentel', 'rental'],
  ] as const)
    assert.ok(isMisspelt(a, b), a);
  for (const [a, b] of [
    ['car', 'cat'],
    ['mail', 'male'],
    ['trip', 'drip'],
    ['house', 'mouse'],
  ] as const)
    assert.ok(!isMisspelt(a, b), a);
  assert.deepEqual(findSkills('', skills), []);
  assert.deepEqual(findSkills('🙂 !!', skills), []);
  const began = performance.now();
  findSkills('word and another flight '.repeat(5_000), skills);
  assert.ok(performance.now() - began < 1_000);
});
