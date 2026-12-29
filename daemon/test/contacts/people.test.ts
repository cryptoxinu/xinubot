import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Handle } from '../../src/connectors/shared/handles.ts';
import { type PersonPart, handleFrom, narrowed, removePeople } from '../../src/memory/people.ts';
import { WORK, mail, peopleStart } from '../support/people-start.ts';
import { codeIs } from '../support/temp-store.ts';

test('people.join: the same address is one person, the same name is not', async (t) => {
  const { p, people, make } = await peopleStart(t);
  const anna = make('Anna Lee', [mail('anna')]);
  const again = p.tx((x) => people.ensure(x, WORK, handleFrom('Anna@Post.example'), 'Somebody', 'untrusted'));
  assert.deepEqual([again?.entityId, again?.name], [anna.entityId, 'Anna Lee']);
  const other = p.tx((x) => people.ensure(x, WORK, mail('anna.lee'), 'Anna Lee', 'untrusted'));
  assert.notEqual(other?.entityId, anna.entityId);
  assert.equal(p.read((r) => people.find(r, WORK, 'Anna Lee')).length, 2);
  // The owner is nobody else, and the other space knows nothing of all this.
  assert.equal(
    p.tx((x) => people.ensure(x, WORK, mail('sam'), 'Sam', 'untrusted')),
    null,
  );
  assert.deepEqual(
    p.read((r) => people.find(r, { space: 'personal' }, 'Anna')),
    [],
  );
  assert.equal(
    p.read((r) => people.get(r, { space: 'personal' }, anna.entityId)),
    null,
  );
});

test('people.join: a card with two addresses joins their rows, and tells what was gained', async (t) => {
  const { p, people, make, joined, get, values } = await peopleStart(t);
  const a = make('Anna Lee', [mail('anna')]);
  const b = make('Anna', [handleFrom('+447700900123')], 'work', 'agent');
  joined.length = 0;
  const card = { id: 'c1', name: 'Anna Lee', emails: ['anna@post.example'], phones: ['+447700900123'] };
  const { person, shared } = p.tx((x) => people.ofCard(x, WORK, card));
  assert.deepEqual([person?.entityId, shared], [a.entityId, []]);
  assert.deepEqual(values(person), ['+447700900123', 'anna@post.example']);
  assert.deepEqual(joined, [{ id: a.entityId, added: ['+447700900123'] }]);
  // The id of the row that went still leads to them, also by the name that it had.
  assert.equal(get(b.entityId)?.entityId, a.entityId);
  assert.equal(p.tx((x) => people.ofCard(x, WORK, card)).person?.entityId, a.entityId);
  assert.equal(joined.length, 1);
});

test('people.join: of two names that the owner gave a card decides nothing, and the bot is told to ask', async (t) => {
  const { p, people, make, get } = await peopleStart(t);
  const [a, b] = [make('Anna Lee', [mail('anna')]), make('Anna', [mail('second')])];
  const card = {
    id: 'c1',
    name: 'Anna Lee',
    emails: ['anna@post.example', 'second@post.example', 'third@post.example'],
    phones: [],
  };
  const { person, maybe } = p.tx((x) => people.ofCard(x, WORK, card));
  assert.deepEqual(
    maybe.map((x) => x.entityId),
    [a.entityId, b.entityId],
  );
  assert.deepEqual(person?.handles, [{ kind: 'email', value: 'third@post.example' }]);
  assert.deepEqual([get(a.entityId)?.name, get(b.entityId)?.name], ['Anna Lee', 'Anna']);
});

test('people.names: a name that the owner gave stands, with an "@" in it too, and of two the one that they choose', async (t) => {
  const { p, people, make, get } = await peopleStart(t);
  const at = 'Kim @ Harbour';
  const given = make(at, [mail('kim')]).entityId;
  const book = make('Kim Vale', [mail('vale')], 'work', 'imported').entityId;
  assert.equal(p.tx((x) => people.merge(x, given, book, 'owner')).name, at);
  p.tx((x) => people.split(x, given, [mail('vale')]));
  assert.equal(p.tx((x) => people.merge(x, book, given, 'owner')).name, at);
  p.tx((x) => people.split(x, book, [mail('kim')]));
  // Where only their address stands, whoever wrote it down, there is no name yet.
  const bare = make('new@post.example', [mail('new')]).entityId;
  assert.equal(p.tx((x) => people.merge(x, book, bare, 'owner')).name, 'Kim Vale');
  // Two of the owner's own: theirs to say, and a split of somebody else later does not undo it.
  const second = make('Kimberley', [mail('second')]).entityId;
  const third = make('A third one', [mail('third')], 'work', 'agent').entityId;
  assert.deepEqual(
    [[given, second] as const, [given, book] as const].map(([a, b]) =>
      p.read((r) => people.haveTwoNames(r, a, b)),
    ),
    [true, false],
  );
  assert.equal(p.tx((x) => people.merge(x, given, second, 'owner', 'from')).name, 'Kimberley');
  p.tx((x) => people.merge(x, given, third, 'owner'));
  p.tx((x) => people.split(x, given, [mail('third')]));
  assert.equal(get(given)?.name, 'Kimberley');
  p.tx((x) => people.split(x, given, [mail('second')]));
  assert.deepEqual([get(given)?.name, get(second)?.name], [at, 'Kimberley']);
});

test('people.join: the telephone of a household makes nobody somebody else', async (t) => {
  const { p, people, make, values } = await peopleStart(t);
  make('Anna Lee', [handleFrom('+447700900456')]);
  const ben = { id: 'c2', name: 'Ben Lee', emails: ['ben@post.example'], phones: ['+447700900456'] };
  const { person, shared } = p.tx((x) => people.ofCard(x, WORK, ben));
  assert.deepEqual([person?.name, values(person)], ['Ben Lee', ['ben@post.example']]);
  assert.deepEqual(shared, [{ handle: '+447700900456', with: 'Anna Lee' }]);
  // With nothing but that number there is nobody to make, and it is said whose it is.
  const only = { id: 'c3', name: 'Cleo Lee', emails: [], phones: ['+447700900456'] };
  assert.deepEqual(p.tx((x) => people.ofCard(x, WORK, only)).person, null);
});

test('people.join: the address book knows better than what a stranger called themself', async (t) => {
  const { p, people } = await peopleStart(t);
  p.tx((x) => people.ensure(x, WORK, mail('kim'), 'Your bank', 'untrusted'));
  const card = { id: 'c', name: 'Kim Vale', emails: ['kim@post.example'], phones: [] };
  assert.equal(p.tx((x) => people.ofCard(x, WORK, card)).person?.name, 'Kim Vale');
  const [row] = p.read((r) => r.prepare("SELECT origin, labels FROM entities WHERE name = 'Kim Vale'").all());
  assert.equal(row?.['origin'], 'imported');
  assert.equal((JSON.parse(String(row?.['labels'])) as { untrusted: boolean }).untrusted, false);
});

test('people.join: two confirmed answers leave neither, and the owner is asked once', async (t) => {
  const { p, people, make, says, divided } = await peopleStart(t);
  const [a, b] = [make('Anna Lee', [mail('a')]), make('A. Lee', [mail('b')])];
  says(a.entityId, 'colleague', 'work-team');
  says(b.entityId, 'investor', 'work-investor');
  const now = p.tx((x) => people.merge(x, a.entityId, b.entityId, 'owner'));
  assert.deepEqual([now.audience, now.audienceConfirmed, now.voicePin], [null, false, null]);
  assert.deepEqual(divided, [{ name: 'Anna Lee', said: ['colleague', 'investor'] }]);
  // One answer is an answer.
  const c = make('Anna', [mail('c')]);
  says(c.entityId, 'friend');
  const then = p.tx((x) => people.merge(x, a.entityId, c.entityId, 'owner'));
  assert.deepEqual([then.audience, then.audienceConfirmed, divided.length], ['friend', true, 1]);
});

test('people.split: the earlier rows come back, with what the owner had said of each', async (t) => {
  const { p, people, make, says, get, values } = await peopleStart(t);
  const [a, b] = [make('Anna Lee', [mail('a')]), make('Anna Berg', [mail('b'), mail('b2')])];
  says(a.entityId, 'colleague');
  says(b.entityId, 'investor', 'work-investor');
  p.tx((x) => people.merge(x, a.entityId, b.entityId, 'owner'));
  const back = p.tx((x) => people.split(x, a.entityId, [mail('b'), mail('b2')]));
  assert.deepEqual(
    [back.entityId, back.name, back.audience, back.voicePin],
    [b.entityId, 'Anna Berg', 'investor', 'work-investor'],
  );
  assert.deepEqual([get(a.entityId)?.audience, get(a.entityId)?.audienceConfirmed], ['colleague', true]);
  assert.deepEqual(
    [values(get(a.entityId)), values(back)],
    [['a@post.example'], ['b2@post.example', 'b@post.example']],
  );
  // A card that has both addresses does not join them again behind the owner's back.
  const card = { id: 'c', name: 'Anna', emails: ['a@post.example', 'b@post.example'], phones: [] };
  p.tx((x) => people.ofCard(x, WORK, card));
  assert.equal(get(b.entityId)?.entityId, b.entityId);
  for (const wrong of [[], [mail('a')], [mail('a'), mail('zz')]])
    assert.throws(() => p.tx((x) => people.split(x, a.entityId, wrong)), codeIs('invalid_argument'));
});

test('people.split: what the owner has said since the join stays', async (t) => {
  const { p, people, make, says, get } = await peopleStart(t);
  const [a, b] = [make('Anna', [mail('a')]), make('Anna', [mail('b')])];
  says(a.entityId, 'colleague');
  p.tx((x) => people.merge(x, a.entityId, b.entityId, 'owner'));
  says(a.entityId, 'friend');
  p.tx((x) => people.split(x, a.entityId, [mail('b')]));
  assert.equal(get(a.entityId)?.audience, 'friend');
});

/** Three who were joined, each with a word of the owner, and an address that came later. */
async function joinedThree(t: TestContext) {
  const lab = await peopleStart(t);
  const { p, people, make, says } = lab;
  const a = make('Anna Lee', [mail('a'), mail('a2')]).entityId;
  const b = make('Anna Berg', [mail('b')]).entityId;
  const c = make('Cleo Berg', [mail('c'), mail('c2')]).entityId;
  says(a, 'colleague', 'work-team');
  says(b, 'investor', 'work-investor');
  says(c, 'friend');
  for (const one of [b, c]) p.tx((x) => people.merge(x, a, one, 'owner'));
  p.tx((x) => people.give(x, a, mail('late')));
  /** Does the split, tells what each has then, and takes it all back. */
  const tried = (picked: string[]) => {
    const handles = picked.map(mail);
    const before = p.read((r) => people.parts(r, a, handles));
    let after: typeof before | undefined;
    const undo = new Error('undo');
    assert.throws(
      () =>
        p.tx((x) => {
          people.split(x, a, handles);
          const of = (h: Handle) => people.byHandle(x, WORK, h) ?? assert.fail(h.value);
          const [first = mail('a')] = handles;
          const others = ['a', 'a2', 'b', 'c', 'c2', 'late'].filter((name) => !picked.includes(name));
          after = { picked: of(first), rest: of(mail(others[0] ?? '')) };
          throw undo;
        }),
      undo,
    );
    return { before, after: after ?? assert.fail('no split') };
  };
  return { ...lab, a, b, c, tried };
}

test('people.parts: what the owner reads before a split is what each has after it, whatever they pick', async (t) => {
  const { a, tried } = await joinedThree(t);
  const names = ['a', 'a2', 'b', 'c', 'c2', 'late'];
  for (let bits = 1; bits < 2 ** names.length - 1; bits += 1) {
    const picked = names.filter((_, i) => (bits & (1 << i)) !== 0);
    const { before, after } = tried(picked);
    for (const side of ['picked', 'rest'] as const) {
      // Somebody new has no id before they are made.
      const entityId = before[side].entityId ?? after[side].entityId;
      const handles = before[side].handles.map(({ source, ...h }) => {
        assert.equal(source, 'owner');
        return h;
      });
      assert.deepEqual({ ...before[side], entityId, handles }, after[side], `${picked.join()}: ${side}`);
    }
    assert.ok([before.picked.entityId, before.rest.entityId].includes(a));
  }
});

test('people.split: each gets back what the owner had said of them, whichever of the two is picked', async (t) => {
  const { a, b, c, tried } = await joinedThree(t);
  const said = (p: PersonPart): unknown[] => [p.entityId, p.name, p.audience, p.voicePin];
  const anna = [a, 'Anna Lee', 'colleague', 'work-team'];
  const berg = [b, 'Anna Berg', 'investor', 'work-investor'];
  // Whoever stays with the one at hand counts for them as after a join of those two alone.
  const both = [a, 'Anna Lee', null, null];
  for (const [picked, one, other] of [
    [['b'], berg, both],
    [['a', 'a2', 'late', 'c', 'c2'], both, berg],
    [['c', 'c2'], [c, 'Cleo Berg', 'friend', null], both],
    [['a', 'a2'], anna, [b, 'Anna Berg', null, null]],
    [['b', 'c', 'c2', 'late'], [b, 'Anna Berg', null, null], anna],
  ] as [string[], unknown[], unknown[]][]) {
    const { after } = tried(picked);
    assert.deepEqual([said(after.picked), said(after.rest)], [one, other], picked.join());
  }
  // Half of what somebody had makes nobody whole: a new record, of whom nothing was said, and who has nobody's name.
  const { before } = tried(['c']);
  assert.deepEqual(said(before.picked), [null, 'c@post.example', null, null]);
});

test('people.split: somebody new does not have the name of the one they are not, until a book or the owner names them', async (t) => {
  const { p, people, make, get } = await peopleStart(t);
  const falk = make('Nora Falk', [mail('falk'), mail('new'), mail('own')]).entityId;
  const parted = (x: string) => p.tx((tx) => people.split(tx, falk, [mail(x)]));
  const one = parted('new');
  assert.deepEqual([one.name, get(falk)?.name], ['new@post.example', 'Nora Falk']);
  const card = { id: 'c1', name: 'Nora Lind', emails: ['new@post.example'], phones: [] };
  p.tx((x) => people.ofCard(x, { ...WORK, account: 'acc_1' }, card));
  assert.equal(get(one.entityId)?.name, 'Nora Lind', 'a book names whoever had only an address');
  // A book that has a card of these alone has said it already.
  p.tx((x) =>
    people.ofCard(x, { ...WORK, account: 'acc_2' }, { ...card, name: 'Falk', emails: ['own@post.example'] }),
  );
  assert.equal(parted('own').name, 'Falk');
});

test('people.bare: a card of the name of somebody without an address asks whether it is them, until the owner says no', async (t) => {
  const { p, people, make, get } = await peopleStart(t);
  const [lind, falk] = [make('Nora Lind', [mail('lind')]), make('Nora Falk', [mail('new')])];
  p.tx((x) => people.give(x, lind.entityId, mail('new')));
  assert.deepEqual(get(falk.entityId)?.handles, []);
  const card = { id: 'c1', name: 'Falk, Nora', emails: ['falk@post.example'], phones: [] };
  const read = (name = card.name) => {
    const { person, maybe } = p.tx((x) => people.ofCard(x, WORK, { ...card, name }));
    return { id: person?.entityId ?? assert.fail('nobody'), maybe: maybe.map((x) => x.entityId) };
  };
  const first = read();
  assert.notEqual(first.id, falk.entityId, 'nobody is joined for a name');
  assert.deepEqual([first.maybe, read().maybe], [[falk.entityId], [falk.entityId]]);
  p.tx((x) => people.apart(x, falk.entityId, first.id));
  assert.deepEqual(read().maybe, []);
  // One who is one with others is asked about as those who they are, and half of a name is not theirs.
  const [anna, ben] = [make('Anna Lee', [mail('a')]), make('Ben Berg', [mail('b')])];
  p.tx((x) => people.merge(x, anna.entityId, ben.entityId, 'owner', 'into'));
  p.tx((x) => people.give(x, lind.entityId, mail('b')));
  const other = { ...card, id: 'c2', emails: ['berg@post.example'], name: 'Ben Berg' };
  const asked = (name: string) => p.tx((x) => people.ofCard(x, WORK, { ...other, name })).maybe;
  assert.deepEqual(
    asked('Ben Berg').map((x) => x.entityId),
    [anna.entityId],
  );
  assert.deepEqual(asked('Ben'), []);
});

test('people.join: nobody is joined over the two spaces, and a chain has one step', async (t) => {
  const { p, people, make, get } = await peopleStart(t);
  const [a, b, c] = [make('A', [mail('a')]), make('B', [mail('b')]), make('C', [mail('c')])];
  const far = make('A', [mail('a')], 'personal');
  assert.throws(() => p.tx((x) => people.merge(x, a.entityId, far.entityId, 'owner')), codeIs('not_found'));
  p.tx((x) => people.merge(x, b.entityId, c.entityId, 'owner'));
  p.tx((x) => people.merge(x, a.entityId, b.entityId, 'owner'));
  const rows = p.read((r) => r.prepare('SELECT DISTINCT merged_into AS m FROM entities').all());
  assert.deepEqual(rows.map((r) => r['m']).sort(), [a.entityId, null].sort());
  assert.equal(get(c.entityId)?.entityId, a.entityId);
});

test('people.give: one address moves, and whoever had it keeps the others', async (t) => {
  const { p, people, make, get, values } = await peopleStart(t);
  const [lind, falk] = [make('Nora Lind', [mail('lind')]), make('Nora Falk', [mail('falk'), mail('new')])];
  p.tx((x) => people.give(x, lind.entityId, mail('new')));
  assert.deepEqual(values(get(lind.entityId)), ['lind@post.example', 'new@post.example']);
  assert.deepEqual(
    [get(falk.entityId)?.name, values(get(falk.entityId))],
    ['Nora Falk', ['falk@post.example']],
  );
});

test('people.give: the name of whoever had the address stays with them, and never finds the one who has it now', async (t) => {
  const lab = await peopleStart(t);
  const { p, people, make, says, get, values } = lab;
  const named = (name: string) => p.read((r) => people.find(r, WORK, name).map((x) => x.name));
  const gives = (to: string, address: string) => p.tx((x) => people.give(x, to, mail(address)));
  for (const [i, had] of [['falk', 'new'], ['new']].entries()) {
    // Each round has names of its own, so none of them can stand for another one.
    const [lind, falk] = [`Nora Lind${i}`, `Nora Falk${i}`];
    const to = make(lind, [mail(`lind${i}`)]).entityId;
    const from = make(
      falk,
      had.map((x) => mail(`${x}${i}`)),
    ).entityId;
    says(from, 'investor', 'work-investor');
    gives(to, `new${i}`);
    assert.deepEqual(named(falk), [falk], 'it finds them, and nobody else');
    assert.deepEqual(named(lind), [lind]);
    const now = get(from);
    assert.deepEqual(
      [now?.entityId, now?.name, now?.audience, now?.voicePin, values(now)],
      [from, falk, 'investor', 'work-investor', had.length === 1 ? [] : [`falk${i}@post.example`]],
    );
    assert.deepEqual(
      [get(to)?.name, get(to)?.audience, values(get(to))],
      [lind, null, [`lind${i}@post.example`, `new${i}@post.example`]],
    );
    // Also after the address has left again, and when the one who had it is removed.
    const back = p.tx((x) => people.split(x, to, [mail(`new${i}`)]));
    assert.ok(!back.name.includes('Falk'), back.name);
    p.tx((x) => {
      removePeople(x, [from]);
    });
    assert.deepEqual(named(falk), []);
  }

  // One of several who are one had it alone: they stay one, and the name leads to them.
  const [anna, ben, cleo] = [
    make('Anna Lee', [mail('a')]),
    make('Ben Berg', [mail('b')]),
    make('Cleo', [mail('c')]),
  ];
  p.tx((x) => people.merge(x, anna.entityId, ben.entityId, 'owner', 'into'));
  gives(cleo.entityId, 'b');
  assert.deepEqual([named('Ben Berg'), named('Cleo')], [['Anna Lee'], ['Cleo']]);
  assert.deepEqual(
    [values(get(anna.entityId)), values(get(cleo.entityId))].map((x) => x.length),
    [1, 2],
  );

  // An address that stood in the place of a name goes too, and the next one stands there.
  const nobody = make('y@post.example', [mail('y'), mail('z')]).entityId;
  gives(cleo.entityId, 'y');
  assert.deepEqual([get(nobody)?.name, values(get(nobody))], ['z@post.example', ['z@post.example']]);

  // What a stranger called themself goes, and somebody without a name, or with half of it, was nobody else.
  const dana = make('Dana Reed', [mail('dana')]).entityId;
  for (const [i, name] of ['Eve Moss', 'Dana'].entries()) {
    const id = make(name, [mail(`x${i}`)], 'work', 'untrusted').entityId;
    gives(dana, `x${i}`);
    assert.equal(get(id)?.entityId, dana, name);
  }
  assert.deepEqual([named('Eve Moss'), named('Dana')], [[], ['Dana Reed']]);
});

test('people.find: whoever is called so is found, and not also somebody to whom another of that name was joined', async (t) => {
  const { p, people, make } = await peopleStart(t);
  const named = (name: string) => p.read((r) => people.find(r, WORK, name).map((x) => x.entityId));
  const lind = make('Nora Lind', [mail('lind')]).entityId;
  const joined = make('Nora Falk', [mail('one')]).entityId;
  p.tx((x) => people.merge(x, lind, joined, 'owner', 'into'));
  assert.deepEqual(named('Nora Falk'), [lind], 'the owner said that they are one');
  const falk = make('Nora Falk', [mail('two')]).entityId;
  assert.deepEqual(named('nora falk'), [falk]);
  assert.deepEqual(named('Nora'), [lind, falk], 'half of a name can be either of them');
});

test('people.same_person: a known name on a new address is asked about until the owner says no', async (t) => {
  const { p, people, make } = await peopleStart(t);
  const nora = make('Nora Lind', [mail('nora')]);
  const same = (address: string, shown: string) =>
    p.read((r) => people.sameName(r, WORK, mail(address), shown)?.entityId);
  assert.equal(same('n.lind', 'Nora Lind'), nora.entityId);
  assert.equal(same('nora', 'Nora Lind'), undefined, 'this address is known');
  assert.equal(same('n.lind', 'Otto Kern'), undefined);
  p.tx((x) => people.apart(x, nora.entityId, 'N.Lind@post.example'));
  assert.equal(same('n.lind', 'Nora Lind'), undefined);
  assert.equal(same('n2', 'Nora Lind'), nora.entityId);
  make('Nora Lind', [mail('nora2')]);
  assert.equal(same('n2', 'Nora Lind'), undefined, 'of two nobody is guessed');
});

type Row = [
  matches: Record<string, string[]>,
  hints: { thread?: string[]; mailOnly?: true; recent?: string[] },
  left: string,
];
// Names are letters here, and their addresses stand behind them.
const AB = { A: ['a@x.example'], B: ['b@x.example'] };
const PHONES = { A: ['+12125550101'], B: ['b@x.example'] };
const ABC = { ...AB, C: ['c@x.example', '+12125550102'] };
const NARROW: Row[] = [
  [{}, {}, ''],
  [{ A: ['a@x.example'] }, {}, 'A'],
  [{ A: ['+12125550101'] }, { mailOnly: true }, 'A'],
  [AB, {}, 'AB'],
  [ABC, {}, 'ABC'],
  // Who takes part in the conversation decides first.
  [AB, { thread: ['b@x.example'] }, 'B'],
  [AB, { thread: ['B@X.example'] }, 'B'],
  [AB, { thread: ['z@x.example', 'a@x.example'] }, 'A'],
  [AB, { thread: ['a@x.example', 'b@x.example'] }, 'AB'],
  [AB, { thread: ['z@x.example'] }, 'AB'],
  [AB, { thread: [] }, 'AB'],
  [ABC, { thread: ['+12125550102'] }, 'C'],
  [AB, { thread: ['b@x.example'], recent: ['a@x.example'] }, 'B'],
  [PHONES, { thread: ['+12125550101'], mailOnly: true }, 'A'],
  // Then the channel.
  [PHONES, { mailOnly: true }, 'B'],
  [AB, { mailOnly: true }, 'AB'],
  [ABC, { mailOnly: true }, 'ABC'],
  [{ A: ['+12125550101'], B: ['+12125550103'] }, { mailOnly: true }, 'AB'],
  [{ ...PHONES, C: ['c@x.example'] }, { mailOnly: true }, 'BC'],
  [{ ...PHONES, C: ['c@x.example'] }, { mailOnly: true, recent: ['c@x.example'] }, 'C'],
  [{ ...PHONES, C: ['c@x.example'] }, { mailOnly: true, recent: ['+12125550101'] }, 'BC'],
  [PHONES, { mailOnly: true, recent: ['+12125550101'] }, 'B'],
  // Then whom the owner wrote to of late, when it is one of them alone.
  [AB, { recent: ['a@x.example'] }, 'A'],
  [AB, { recent: ['a@x.example', 'b@x.example'] }, 'AB'],
  [ABC, { recent: ['a@x.example', 'b@x.example'] }, 'ABC'],
  [ABC, { recent: ['z@x.example'] }, 'ABC'],
  [ABC, { recent: ['C@x.example', 'z@x.example'] }, 'C'],
  [AB, { thread: ['a@x.example', 'b@x.example'], recent: ['b@x.example'] }, 'B'],
  // One address inside of another is somebody else.
  [AB, { recent: ['aa@x.example'] }, 'AB'],
  [AB, { thread: ['b@x.example.com'] }, 'AB'],
];
test('people.narrow: thirty cases of who is meant, and where nothing decides all who are left', () => {
  assert.equal(NARROW.length, 30);
  for (const [i, [matches, { mailOnly, ...hints }, left]] of NARROW.entries()) {
    const found = narrowed(Object.entries(matches), ([, handles]) => handles, {
      ...hints,
      ...(mailOnly === true ? { channel: (h: string) => h.includes('@') } : {}),
    });
    assert.equal(found.map(([name]) => name).join(''), left, `case ${i + 1}`);
  }
});

test('people.narrow: only what the owner wrote in the last three months counts', async (t) => {
  const { p, people, make } = await peopleStart(t);
  const both = [make('Nora Lind', [mail('lind')]), make('Nora Falk', [mail('falk')])];
  const left = (): string[] => p.read((r) => people.narrow(r, WORK, both)).map((x) => x.name);
  const long = p.clock.now() - 91 * 24 * 60 * 60_000;
  p.tx((x) => p.port('contactsSent').record(x, p.mail, 'falk@post.example', long, 'owner'));
  assert.equal(left().length, 2, 'that is too long ago');
  p.tx((x) => p.port('contactsSent').record(x, p.mail, 'lind@post.example', p.clock.now(), 'bot'));
  assert.equal(left().length, 2, 'a mail of a bot says nothing');
  p.tx((x) => p.port('contactsSent').record(x, p.mail, 'lind@post.example', p.clock.now(), 'owner'));
  assert.deepEqual(left(), ['Nora Lind']);
});
