import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContactCard, FromCard, Person } from '../../src/memory/people.ts';
import { handleFrom, letGoOfPeople } from '../../src/memory/people.ts';
import { cardRef } from '../../src/memory/people-handles.ts';
import { WORK, mail, peopleStart } from '../support/people-start.ts';

const BOOK = `acc_${'0'.repeat(25)}1`;
const OTHER = `acc_${'0'.repeat(25)}2`;
const from = (account = BOOK) => ({ ...WORK, account });
const HOME = '+447700900123';
const card = (id: string, name: string, emails: string[], phones: string[] = []): ContactCard => ({
  ...{ id, name, phones },
  emails: emails.map((x) => `${x}@post.example`),
});
type Lab = Awaited<ReturnType<typeof peopleStart>>;
const reads = ({ p, people }: Lab, c: ContactCard, account = BOOK): FromCard =>
  p.tx((x) => people.ofCard(x, from(account), c));
/** The book as it is now, looked at again. */
const looks = ({ p, people }: Lab, all: ContactCard[], isWhole = true, account = BOOK): void =>
  p.tx((x) => {
    const cards = new Map(all.map((c) => [cardRef(account, c.id), c]));
    people.refresh(x, from(account), (refs) => new Map([...cards].filter(([ref]) => refs.has(ref))), isWhole);
  });
const old = (p: Person | null): string[] =>
  (p?.handles ?? []).filter((h) => h.old === true).map((h) => h.value);
const count = ({ p, people }: Lab): number => p.read((r) => people.all(r, WORK)).length;

// -- Who is one

test('people.join: a card without a name joins nobody, whatever stands in the place of it', async (t) => {
  for (const name of ['', '…', '?!', 'a@post.example', '+44 7700 900123', '07700/900123']) {
    const lab = await peopleStart(t);
    const [a, b] = [lab.make('Anna Lee', [mail('a')]), lab.make('Ben Holt', [mail('b')])];
    const { person, shared, maybe } = reads(lab, card('c', name, ['a', 'b']));
    assert.deepEqual([person, maybe, shared.length], [null, [], 2], name);
    assert.deepEqual(
      [lab.get(a.entityId)?.entityId, lab.get(b.entityId)?.entityId],
      [a.entityId, b.entityId],
      name,
    );
  }
});

test('people.join: a short name on a card makes one of two people only where all of their names agree', async (t) => {
  const lab = await peopleStart(t);
  const [lee, berg] = [lab.make('Anna Lee', [mail('lee')]), lab.make('Anna Berg', [mail('berg')])];
  const { person, maybe } = reads(lab, card('c', 'Anna', ['lee', 'berg', 'new']));
  assert.deepEqual(maybe.map((x) => x.entityId).sort(), [lee.entityId, berg.entityId].sort());
  // The address that nobody has yet is that of the card, and of neither of the two.
  assert.deepEqual([person?.name, lab.values(person)], ['Anna', ['new@post.example']]);
  assert.deepEqual([lab.values(lab.get(lee.entityId)), lab.joined], [['lee@post.example'], []]);
  // With the whole name there is one of them.
  const whole = reads(lab, card('d', 'Anna Lee', ['lee', 'new']));
  assert.deepEqual([whole.person?.entityId, whole.maybe], [lee.entityId, []]);
  assert.equal(count(lab), 2);
});

test('people.join: whoever only a stranger has named stands in nobody’s way', async (t) => {
  const lab = await peopleStart(t);
  const { p, people } = lab;
  const kim = lab.make('Kim Vale', [mail('kim')]);
  p.tx((x) => people.ensure(x, WORK, mail('bank'), 'Your bank', 'untrusted'));
  p.tx((x) => people.ensure(x, WORK, handleFrom(HOME), null, 'untrusted'));
  const { person, maybe } = reads(lab, card('c', 'Kim Vale', ['kim', 'bank'], [HOME]));
  assert.deepEqual([person?.entityId, maybe, count(lab)], [kim.entityId, [], 1]);
});

test('people.join: a No to an address holds on for whoever has that address by now', async (t) => {
  const lab = await peopleStart(t);
  const { p, people } = lab;
  const nora = lab.make('Nora Lind', [mail('nora')]);
  p.tx((x) => people.apart(x, nora.entityId, 'n.lind@post.example'));
  const both = card('c', 'Nora Lind', ['nora', 'n.lind']);
  // As long as nobody has it, it is not hers either.
  const first = reads(lab, both).person;
  assert.deepEqual([first?.entityId, lab.values(first)], [nora.entityId, ['nora@post.example']]);
  const other = lab.make('Nora Lind', [mail('n.lind')]);
  reads(lab, both);
  assert.equal(lab.get(other.entityId)?.entityId, other.entityId);
  assert.deepEqual(lab.values(lab.get(nora.entityId)), ['nora@post.example']);
});

test('people.confirmed: whoever the owner has spoken of gains no address before they say so', async (t) => {
  for (const pin of [null, 'work-team']) {
    const lab = await peopleStart(t);
    const { p, people } = lab;
    const dana = lab.make('Dana Reed', [mail('dana')]);
    if (pin === null) lab.says(dana.entityId, 'colleague');
    else p.tx((x) => people.pinVoice(x, dana.entityId, pin));
    lab.joined.length = 0;
    const both = card('c', 'Dana Reed', ['dana', 'new']);
    const { person, maybe } = reads(lab, both);
    assert.deepEqual(
      maybe.map((x) => x.entityId),
      [dana.entityId],
    );
    assert.deepEqual(lab.values(lab.get(dana.entityId)), ['dana@post.example']);
    assert.deepEqual([lab.values(person), lab.joined], [['new@post.example'], []]);
    // The same card again makes nobody more.
    assert.equal(reads(lab, both).person?.entityId, person?.entityId);
    assert.equal(count(lab), 2);
    // The owner says yes, and what they said of her holds for both.
    p.tx((x) => people.merge(x, dana.entityId, person?.entityId ?? '', 'owner'));
    const after = reads(lab, both);
    assert.deepEqual([after.person?.entityId, after.maybe], [dana.entityId, []]);
    assert.deepEqual(lab.values(after.person), ['dana@post.example', 'new@post.example']);
  }
});

test('people.confirmed: a row that the owner has not spoken of is not joined to one of whom they have', async (t) => {
  const lab = await peopleStart(t);
  const [a, b] = [lab.make('Dana Reed', [mail('a')]), lab.make('Dana', [mail('b')])];
  lab.says(a.entityId, 'investor');
  const { person, maybe } = reads(lab, card('c', 'Dana Reed', ['a', 'b']));
  assert.deepEqual([person?.entityId, maybe.map((x) => x.entityId)], [b.entityId, [a.entityId]]);
  assert.equal(count(lab), 2);
});

test('people.join: answers that do not agree leave neither of them, and are asked about once', async (t) => {
  type Said = [audience: string, pin: string | null];
  const all: [Said, Said, string[]][] = [
    [['colleague', 'work-team'], ['colleague', 'work-dana'], ['colleague']],
    [
      ['colleague', 'work-team'],
      ['friend', 'work-team'],
      ['colleague', 'friend'],
    ],
    [
      ['colleague', null],
      ['friend', 'work-dana'],
      ['colleague', 'friend'],
    ],
  ];
  for (const [one, two, said] of all) {
    const lab = await peopleStart(t);
    const { p, people } = lab;
    const [a, b] = [lab.make('Dana Reed', [mail('a')]), lab.make('Dana', [mail('b')])];
    lab.says(a.entityId, ...one);
    lab.says(b.entityId, ...two);
    const now = p.tx((x) => people.merge(x, a.entityId, b.entityId, 'owner'));
    // Of two answers no half is kept: the voice of one beside the word for the other is what nobody has said.
    assert.deepEqual([now.audience, now.audienceConfirmed, now.voicePin], [null, false, null], said.join());
    assert.deepEqual(lab.divided, [{ name: 'Dana Reed', said }]);
  }
});

// -- What a card says no more

test('people.retired: an address that the card has no more is known, and is not one to write to', async (t) => {
  const lab = await peopleStart(t);
  const was = card('c', 'Dana Reed', ['dana', 'dana.old']);
  const id = reads(lab, was).person?.entityId ?? assert.fail();
  assert.deepEqual(old(lab.get(id)), []);
  looks(lab, [card('c', 'Dana Reed', ['dana'])]);
  assert.deepEqual(old(lab.get(id)), ['dana.old@post.example']);
  // It still says who writes from there.
  assert.equal(lab.p.read((r) => lab.people.byHandle(r, WORK, mail('dana.old')))?.entityId, id);
  // It comes back with the card.
  reads(lab, was);
  assert.deepEqual(old(lab.get(id)), []);
  // A card that is gone has none of them.
  looks(lab, []);
  assert.deepEqual(old(lab.get(id)).sort(), ['dana.old@post.example', 'dana@post.example']);
});

test('people.retired: a book that broke off, or another one that has the address, takes nothing away', async (t) => {
  const lab = await peopleStart(t);
  const both = card('c', 'Dana Reed', ['dana']);
  const id = reads(lab, both).person?.entityId ?? assert.fail();
  looks(lab, [], false);
  assert.deepEqual(old(lab.get(id)), []);
  // A card that was found in the part that came does say it.
  reads(lab, card('c', 'Dana Reed', ['dana', 'more']));
  looks(lab, [both], false);
  assert.deepEqual(old(lab.get(id)), ['more@post.example']);
  reads(lab, card('zz', 'Dana Reed', ['dana']), OTHER);
  looks(lab, []);
  assert.deepEqual(old(lab.get(id)), ['more@post.example']);
  looks(lab, [], true, OTHER);
  assert.deepEqual(old(lab.get(id)).sort(), ['dana@post.example', 'more@post.example']);
});

test('people.retired: what the owner says after it holds without a card, and goes along when two are joined', async (t) => {
  const lab = await peopleStart(t);
  const { p, people } = lab;
  const dana = lab.make('Dana Reed', [mail('dana')]);
  reads(lab, card('c', 'Dana Reed', ['dana', 'new']));
  looks(lab, []);
  assert.deepEqual(old(lab.get(dana.entityId)).sort(), ['dana@post.example', 'new@post.example']);
  for (const address of ['dana', 'new']) p.tx((x) => people.give(x, dana.entityId, mail(address)));
  assert.deepEqual(old(lab.get(dana.entityId)), []);
  const other = reads(lab, card('d', 'D. Reed', ['third'])).person?.entityId ?? assert.fail();
  looks(lab, []);
  p.tx((x) => people.merge(x, dana.entityId, other, 'owner'));
  assert.deepEqual(old(lab.get(dana.entityId)), ['third@post.example']);
});

test('people.forgotten: the addresses that only a forgotten book had go with it, and no others', async (t) => {
  const lab = await peopleStart(t);
  const { p } = lab;
  const dana = lab.make('Dana Reed', [mail('dana')]);
  reads(lab, card('c', 'Dana Reed', ['dana', 'book', 'both']));
  reads(lab, card('zz', 'Dana Reed', ['dana', 'both']), OTHER);
  p.tx((x) => {
    letGoOfPeople(x, [BOOK]);
  });
  assert.deepEqual(lab.values(lab.get(dana.entityId)), ['both@post.example', 'dana@post.example']);
  const [row] = p.read((r) => r.prepare('SELECT handles, labels FROM entities').all());
  assert.doesNotMatch(JSON.stringify(row), new RegExp(BOOK));
  assert.match(String(row?.['handles']), new RegExp(OTHER));
});

test('people.forgotten: an address that one book has no more goes with the last book that had it', async (t) => {
  const lab = await peopleStart(t);
  const dana = lab.make('Dana Reed', [mail('dana')]);
  reads(lab, card('c', 'Dana Reed', ['dana', 'extra']));
  reads(lab, card('zz', 'Dana Reed', ['dana', 'extra']), OTHER);
  looks(lab, [card('c', 'Dana Reed', ['dana'])]);
  assert.deepEqual(old(lab.get(dana.entityId)), []);
  const forget = (book: string): void =>
    lab.p.tx((x) => {
      letGoOfPeople(x, [book]);
    });
  forget(BOOK);
  assert.deepEqual(lab.values(lab.get(dana.entityId)), ['dana@post.example', 'extra@post.example']);
  forget(OTHER);
  // The one that the owner knew by themselves is all there is, and it is one to write to.
  assert.deepEqual(lab.values(lab.get(dana.entityId)), ['dana@post.example']);
  assert.deepEqual(old(lab.get(dana.entityId)), []);
});
