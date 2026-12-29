import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { builtinSkills } from '../../src/skills/disk-source.ts';
import { type Findable, findSkills, isMisspelt, stem } from '../../src/skills/find.ts';

const FILES = join(import.meta.dirname, '../fixtures/skills');
const read = <T>(file: string): T => JSON.parse(readFileSync(join(FILES, file), 'utf8')) as T;
type Said = { say: string; find: string | null };
type Taught = Record<'name' | 'title' | 'description' | 'when' | 'body', string> & { notFor?: string[] };
/** A skill that no rule was written for, with wishes that mean it and messages that only sound like it. */
type Unseen = Taught & { says: string[]; near: string[] };

const findable = ({ name, title, description, when, body, notFor = [] }: Taught): Findable => ({
  // The owner taught them, so no bot changes their steps.
  ...{ name, about: { title, description, when: [when], notFor, body, isFixed: true } },
});
const shipped = (await builtinSkills().list()).filter((s) => s.off !== true);
const taught = read<Taught[]>('taught.json').map(findable);
const skills: Findable[] = [...taught, ...shipped];

/** Their examples were chosen so that words alone find each of them. */
const WRITTEN_FOR_IT = new Set([
  ...['checked-research', 'follow-up', 'learn-a-subject', 'meeting-preparation', 'show-it-well'],
  'week-review',
]);

/** `right`: the skill that is meant comes first. Another one in its place is wrong, also with the right one behind it. */
function measured(said: readonly Said[], among: readonly Findable[]) {
  const got = said.map((s) => ({ ...s, first: findSkills(s.say, among)[0]?.name ?? null }));
  const meant = got.filter((s) => s.find !== null);
  for (const s of meant) {
    if (s.first !== null && s.first !== s.find) console.log('finding mismatch', s);
  }
  const none = got.filter((s) => s.find === null);
  return {
    ...{ meant: meant.length, none: none.length },
    right: meant.filter((s) => s.first === s.find).length,
    wrong: meant.filter((s) => s.first !== null && s.first !== s.find).length,
    quiet: none.filter((s) => s.first === null).length,
  };
}
const unseen = (file: string) => {
  const them = read<Unseen[]>(file);
  const names = new Set(them.map((s) => s.name));
  // One of them makes notes of a podcast, as `sum-up` does. An owner who has both means either.
  const others = shipped.filter((s) => s.name !== 'sum-up');
  const among = [...them.map(findable), ...taught.filter((s) => !names.has(s.name)), ...others];
  const said = them.flatMap((s) => [
    ...s.says.map((say) => ({ say, find: s.name })),
    ...s.near.map((say) => ({ say, find: null })),
  ]);
  return measured(said, among);
};

test('finding: the skill that is meant, by words that are not its own, misspelt, short and dictated', () => {
  const everyday = read<string[]>('everyday.json').map((say) => ({ say, find: null }));
  assert.equal(new Set(everyday.map((s) => s.say)).size, 100);
  const m = {
    tuned: measured(read<Said[]>('tuned.json'), skills),
    held: measured(read<Said[]>('held-out.json'), skills),
    unseenTuned: unseen('unseen-tuned.json'),
    unseenHeld: unseen('unseen-held-out.json'),
    everyday: measured(everyday, skills),
  };
  for (const [name, { right, meant, wrong, quiet, none }] of Object.entries(m))
    console.log(`finding, ${name}: ${right} of ${meant} right, ${wrong} wrong, quiet in ${quiet} of ${none}`);
  assert.ok(m.tuned.right >= 34 && m.tuned.quiet >= 13);
  assert.ok(m.held.right >= 34 && m.held.wrong <= 3 && m.held.quiet >= 21);
  // Skills for which no rule and no word was written: this is what words alone reach (entry 384).
  assert.ok(m.unseenTuned.right >= 22 && m.unseenTuned.wrong <= 1 && m.unseenTuned.quiet >= 7);
  assert.ok(m.unseenHeld.right >= 17 && m.unseenHeld.wrong <= 1 && m.unseenHeld.quiet >= 6);
  // Most of these hold a word of a skill and do not mean it.
  assert.ok(m.everyday.quiet >= 88);
});

test('finding: each skill that ships is found by words of its own, and none is taken for another', () => {
  for (const { name, about } of shipped.filter((s) => s.about.when.length > 0)) {
    const firsts = about.when.map((say) => findSkills(say, shipped)[0]?.name ?? null);
    assert.deepEqual(
      firsts.filter((f) => f !== null && f !== name),
      [],
      name,
    );
    const found = firsts.filter((f) => f === name).length;
    // What is said in everyday words alone is left to the meaning of the sentence.
    assert.ok(found >= (WRITTEN_FOR_IT.has(name) ? about.when.length : 2), `${name}: ${found}`);
    const against = about.notFor.filter((say) => findSkills(say, shipped).some((f) => f.name === name));
    // The one word of it is the name of the skill.
    assert.deepEqual(against, name === 'designing-a-bot' ? ['are you a bot'] : [], name);
  }
});

test('finding: the skills that ship, by sentences that are not their own', () => {
  const said = read<Said[]>('shipped-tuned.json');
  for (const { name } of shipped.filter((s) => s.about.when.length > 0))
    assert.ok(said.filter((s) => s.find === name).length >= 4, name);
  const m = measured(said, skills);
  console.log(
    `finding, shipped: ${m.right} of ${m.meant} right, ${m.wrong} wrong, quiet in ${m.quiet} of ${m.none}`,
  );
  // Beside the skills that ship alone: the other ones were made up for the tests above.
  const hits = shipped
    .filter((s) => s.about.when.length > 0)
    .map(({ name }) => {
      const its = said.filter((s) => s.find === name);
      const found = its.filter((s) => findSkills(s.say, shipped)[0]?.name === name).length;
      return { name, found, of: its.length };
    });
  console.log(`finding, shipped, each: ${hits.map((h) => `${h.name} ${h.found} of ${h.of}`).join(', ')}`);
  const never = hits.filter((h) => h.found === 0).map((h) => h.name);
  assert.deepEqual(never, [], 'no sentence that is not its own finds it');
  // Most of these share no word with their skill: this is what words alone reach, before meaning is weighed.
  // The skills made up for the tests above are among them, so a sentence more can also find one of those.
  assert.ok(m.right >= 58 && m.wrong <= 15 && m.quiet >= 42);
});

test('finding: what a skill is not for weighs as much as what it is for', () => {
  const about = {
    ...{
      title: 'Flights',
      description: 'Looks for flights on points.',
      when: ['when I want to fly somewhere'],
    },
    body: '1. Look at skyhopper.example.\n',
  };
  const find = (say: string, notFor: string[]): string[] =>
    findSkills(say, [{ name: 'award-flights', about: { ...about, notFor } }, ...shipped]).map((f) => f.name);
  const not = ['when I only ask when a flight leaves or lands'];
  assert.deepEqual(find('my flight leaves from pier nine', []), ['award-flights']);
  assert.deepEqual(find('my flight leaves from pier nine', not), []);
  assert.deepEqual(find('look for a flight on points to rome', not), ['award-flights']);
  for (const say of [
    'is my account overdrawn',
    'delete that email',
    'how do I sign a pdf',
    'connect me with a plumber',
  ])
    assert.deepEqual(find(say, not), [], say);
});

test('finding: a sentence that a skill gives for itself is not held against it for one word of what it is not for', () => {
  for (const say of ['connect an account', 'connect my google account'])
    assert.equal(findSkills(say, shipped)[0]?.name, 'adding-a-connector', say);
  assert.deepEqual(findSkills('how much is on my bank account', shipped), []);
});

test('finding: a huge or hostile text of a skill costs little, and only its beginning is searched', () => {
  const about = { title: '', description: 'Does it.', when: [], notFor: [] };
  const began = performance.now();
  for (const body of [
    'a'.repeat(1_000_000),
    'a-'.repeat(500_000),
    'aaaa.'.repeat(200_000),
    'www.'.repeat(250_000),
  ])
    findSkills('zebra crossing', [{ name: 'huge', about: { ...about, body } }]);
  assert.ok(performance.now() - began < 1_000, `${performance.now() - began} ms`);
  const body = `${'x '.repeat(4_000)} roomfinder.example zebras cross.`;
  assert.deepEqual(findSkills('roomfinder zebras', [{ name: 'huge', about: { ...about, body } }]), []);
  assert.equal(
    findSkills('roomfinder zebras', [{ name: 'huge', about: { ...about, body: body.slice(200) } }]).length,
    1,
  );
});

test('finding: the words of the steps find no skill by themselves, and part two that are as good', () => {
  const skill = (name: string, body: string): Findable => ({
    name,
    about: { title: '', description: 'Compares hotels.', when: ['compare hotels'], notFor: [], body },
  });
  const [plain, landlord] = [skill('a-plain', 'Go.'), skill('b-other', 'Send the invoice to the landlord.')];
  // Among several others, as a word that every skill has says little.
  const others = ['piano', 'tomato', 'chess', 'violin', 'marathon', 'pottery'].map((w): Findable => ({
    name: `about-${w}`,
    about: { title: '', description: `Knows ${w}.`, when: [], notFor: [], body: '' },
  }));
  const names = (say: string, second = landlord): string[] =>
    findSkills(say, [plain, second, ...others]).map((s) => s.name);
  assert.deepEqual(names('send the invoice to the landlord'), []);
  assert.equal(names('compare hotels')[0], 'a-plain');
  assert.equal(names('compare hotels for the landlord')[0], 'b-other');
  // What ships and what the owner taught changes under no bot's hand, so there the steps do find it.
  const taught = { ...landlord, about: { ...landlord.about, isFixed: true as const } };
  assert.deepEqual(names('send the invoice to the landlord', taught), ['b-other']);
});

test('finding: a name that the owner writes is certain, and "not this" is kept', () => {
  assert.deepEqual(findSkills('run rental-cars for friday', skills), [{ name: 'rental-cars', named: true }]);
  assert.deepEqual(findSkills('/flat-hunt', skills), [{ name: 'flat-hunt', named: true }]);
  const about = { title: 'Digest', description: 'The digest.', when: ['the morning digest'], body: '' };
  const digest = [{ name: 'digest', about: { ...about, notFor: ['digest of the book I read'] } }];
  const learn = '/learn garden.example/watering';
  assert.deepEqual(findSkills(learn, shipped), [{ name: 'learn-from-a-page', named: true }]);
  const own = { name: 'learn', about: { ...about, notFor: [] } };
  assert.deepEqual(findSkills(learn, [...shipped, own]), [{ name: 'learn', named: true }]);
  assert.equal(findSkills('/digest', digest)[0]?.named, true);
  assert.equal(findSkills('digest please', digest)[0]?.named, false);
  assert.deepEqual(findSkills('a digest of that book I read', digest), []);
});

test('finding: a skill is named as a skill, and not by the same words in a sentence about something else', () => {
  const named = (say: string): string[] => findSkills(say, shipped).flatMap((f) => (f.named ? [f.name] : []));
  for (const { name } of shipped) {
    const words = name.replaceAll('-', ' ');
    for (const say of [
      `/${name}`,
      `/${name} for the offer`,
      `use the ${name} skill`,
      `Use the ${words} skill for this, please`,
      `load the skill ${name}`,
      `use ${name} for the offer`,
      name,
      `${name} please`,
    ])
      assert.deepEqual(named(say), [name], say);
    for (const say of [
      `my ${name} appointment is on Monday`,
      `move the ${name} appointment to Friday`,
      `what does ${words} mean`,
      `the ${name}s are done`,
      `see example.com/${name}/today`,
      `they use ${name} meetings at work`,
    ])
      assert.deepEqual(named(say), [], say);
  }
  for (const say of ['when is my follow-up appointment', 'book the follow-up', 'a follow-up question'])
    assert.deepEqual(named(say), [], say);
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
    ['expence', 'expense'],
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
