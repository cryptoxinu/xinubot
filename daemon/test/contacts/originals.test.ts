import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ContactCard, Person, PersonPart } from '../../src/memory/people.ts';
import { handleFrom, letGoOfPeople } from '../../src/memory/people.ts';
import { WORK, mail, peopleStart } from '../support/people-start.ts';

type Lab = Awaited<ReturnType<typeof peopleStart>>;
const BOOK = `acc_${'0'.repeat(25)}1`;
const card = (id: string, name: string, ...emails: string[]): ContactCard => ({
  ...{ id, name, phones: [] },
  emails: emails.map((x) => `${x}@post.example`),
});
const reads = ({ p, people }: Lab, c: ContactCard, account = BOOK): Person =>
  p.tx((x) => people.ofCard(x, { ...WORK, account }, c)).person ?? assert.fail('nobody');
const forgets = ({ p }: Lab): void =>
  p.tx((x) => {
    letGoOfPeople(x, [BOOK]);
  });
const joins = ({ p, people }: Lab, into: string, from: string, name?: 'into' | 'from'): Person =>
  p.tx((x) => people.merge(x, into, from, 'owner', name));
const splits = ({ p, people }: Lab, id: string, ...picked: string[]): Person =>
  p.tx((x) => people.split(x, id, picked.map(mail)));
const who = (p: Person | null): Person => p ?? assert.fail('nobody');
/** All that is said of somebody, their addresses in one order. */
const all = (p: Person | PersonPart | null): unknown[] => [
  ...[p?.entityId, p?.name, p?.audience, p?.voicePin],
  (p?.handles ?? []).map((h) => h.value.replace('@post.example', '')).sort(),
];
const stateOf = ({ p, people }: Lab, id: string): string =>
  p.read(
    (r) =>
      people
        .states(r, [who(people.get(r, WORK, id))])
        .values()
        .next().value ?? '',
  );

/** Three with a name, an answer and a voice of their own. */
async function three(t: TestContext) {
  const lab = await peopleStart(t);
  const [a, b, c] = (
    [
      ['Anna Lee', ['a', 'a2'], 'colleague', 'work-team'],
      ['Ben Berg', ['b'], 'investor', 'work-investor'],
      ['Cleo Moss', ['c'], 'friend', 'work-friend'],
    ] as const
  ).map(([name, addresses, audience, voice]) => {
    const { entityId } = lab.make(name, addresses.map(mail));
    lab.says(entityId, audience, voice);
    return entityId;
  }) as [string, string, string];
  const were = [a, b, c].map((id) => all(lab.get(id)));
  return { lab, a, b, c, were };
}

test('people.split: in however many steps, each is again who they were, under their own id', async (t) => {
  const { lab, a, b, c, were } = await three(t);
  const isAsBefore = (why: string): void => {
    assert.deepEqual(
      [a, b, c].map((id) => all(lab.get(id))),
      were,
      why,
    );
  };
  const orders: [string, [string, string][]][] = [
    [
      'b and c to a',
      [
        [a, b],
        [a, c],
      ],
    ],
    [
      'c to b, both to a',
      [
        [b, c],
        [a, b],
      ],
    ],
    [
      'a to c, b to them',
      [
        [c, a],
        [a, b],
      ],
    ],
  ];
  for (const [how, pairs] of orders)
    for (const [first, second] of [
      [['b', 'c'], ['c']],
      [['b', 'c'], ['b']],
      [['c'], ['b']],
      [
        ['a', 'a2'],
        ['a', 'a2'],
      ],
      [['a', 'a2', 'c'], ['c']],
    ] as [string[], string[]][]) {
      for (const [into, from] of pairs) joins(lab, into, from);
      splits(lab, a, ...first);
      // Whoever has the address by now, and somebody else with it.
      const { entityId, handles } = who(
        lab.p.read((r) => lab.people.byHandle(r, WORK, mail(second[0] ?? ''))),
      );
      if (handles.length > second.length) splits(lab, entityId, ...second);
      const [b1, c1] = [b, c].map((id) => who(lab.get(id)));
      if (b1?.entityId === c1?.entityId) splits(lab, b, 'c');
      isAsBefore(`${how}: ${first.join()}, then ${second.join()}`);
    }
});

test('people.split: two who were one before a join are again who they were, also where the other has more addresses', async (t) => {
  const { lab, a, b, c, were } = await three(t);
  joins(lab, b, a);
  const both = all(lab.get(b));
  assert.deepEqual(both.slice(0, 2), [b, 'Ben Berg']);
  joins(lab, c, b);
  assert.equal(splits(lab, c, 'a', 'a2', 'b').entityId, b);
  assert.deepEqual(all(lab.get(b)), both);
  assert.deepEqual(all(lab.get(c)), were[2]);
  splits(lab, b, 'a', 'a2');
  assert.deepEqual(
    [a, b, c].map((id) => all(lab.get(id))),
    were,
  );
});

test('people.split: whoever has no address any more goes with those they were one with before', async (t) => {
  // In which order they became one, whose addresses are picked, and which side the owner picks.
  const orders: [string, string, string][] = [
    ['ab', 'ac', 'c'],
    ['ab', 'ac', 'a'],
    ['ab', 'ca', 'a'],
    ['ab', 'ca', 'c'],
    ['ba', 'bc', 'a'],
    ['ba', 'bc', 'c'],
    ['ba', 'cb', 'a'],
  ];
  for (const [first, then, picked] of orders)
    await t.test(`${first}, then ${then}, and the owner picks ${picked}`, async (s) => {
      const { lab, a, b, c, were } = await three(s);
      const d = lab.make('Dora Falk', [mail('d')]).entityId;
      const ids: Record<string, string> = { a, b, c };
      for (const [into = '', from = ''] of [first, then]) joins(lab, ids[into] ?? '', ids[from] ?? '');
      lab.p.tx((x) => lab.people.give(x, d, mail('b')));
      const id = who(lab.get(a)).entityId;
      assert.equal(lab.get(b)?.entityId, id, 'they are one all the same');
      splits(lab, id, ...(picked === 'a' ? ['a', 'a2'] : ['c']));
      assert.equal(lab.get(b)?.entityId, lab.get(a)?.entityId);
      assert.deepEqual(all(lab.get(c)), were[2]);
      assert.deepEqual(all(lab.get(a))[4], ['a', 'a2']);

      // By their id they are parted too, and are again who they were, but for the address.
      const left = who(lab.get(a)).entityId;
      const other = lab.p.tx((x) => lab.people.split(x, left, [handleFrom(b)]));
      assert.equal(other.entityId, left === a ? b : a);
      assert.deepEqual(
        [all(lab.get(a)), all(lab.get(b))],
        [were[0], [b, 'Ben Berg', 'investor', 'work-investor', []]],
      );
      assert.equal(
        lab.p.read((r) => lab.people.areApart(r, a, b)),
        true,
      );
    });
});

test('people.split: every address can be picked where somebody without one stays', async (t) => {
  const { lab, a, b, c, were } = await three(t);
  joins(lab, a, b);
  lab.p.tx((x) => lab.people.give(x, c, mail('b')));
  // A join of before it was written down who had been one.
  lab.p.tx((x) =>
    x.prepare("UPDATE entities SET join_state = json_remove(join_state, '$.bonds') WHERE id = ?").run([a]),
  );
  assert.equal(splits(lab, a, 'a', 'a2').entityId, b);
  assert.deepEqual(all(lab.get(a)), were[0]);
  assert.deepEqual(all(lab.get(b)).slice(0, 2), [b, 'Ben Berg']);
  assert.throws(() => splits(lab, a, 'a', 'a2'));
});

test('people.give: whoever had the address is another one than whoever has it now, with each of those they are one with', async (t) => {
  const { lab, a, b, c } = await three(t);
  joins(lab, a, b);
  lab.p.tx((x) => lab.people.give(x, c, mail('b')));
  for (const one of [a, b])
    assert.equal(
      lab.p.read((r) => lab.people.areApart(r, one, c)),
      true,
    );
  // A card that has an address of each does not make them one again.
  reads(lab, card('k', 'Cleo Moss', 'a', 'b'));
  assert.notEqual(lab.get(a)?.entityId, lab.get(c)?.entityId);
});

test('people.split: a voice that the owner chose for both stays with one, and the name of each comes back', async (t) => {
  const lab = await peopleStart(t);
  const a = reads(lab, card('c', 'B. Holt', 'a')).entityId;
  const b = lab.make('Ben', [mail('b')]).entityId;
  lab.says(b, 'friend', 'work-friend');
  assert.equal(joins(lab, a, b).name, 'Ben');
  lab.p.tx((x) => lab.people.pinVoice(x, a, 'work-team'));
  const before = lab.p.read((r) => lab.people.parts(r, a, [mail('b')]));
  splits(lab, a, 'b');
  assert.deepEqual(
    [all(lab.get(a)), all(lab.get(b))],
    [
      [a, 'B. Holt', null, 'work-team', ['a']],
      [b, 'Ben', 'friend', 'work-friend', ['b']],
    ],
  );
  assert.deepEqual([all(before.rest), all(before.picked)], [all(lab.get(a)), all(lab.get(b))]);
});

test('people.split: each field that the owner has said since a join holds by itself', async (t) => {
  const { lab, a, b, c } = await three(t);
  joins(lab, b, c);
  // Neither of two answers holds, and then the owner says one of the two things of both.
  assert.deepEqual(all(lab.get(b)).slice(2, 4), [null, null]);
  lab.p.tx((x) => lab.people.pinVoice(x, b, 'work-board'));
  assert.deepEqual(all(lab.get(b)).slice(2, 4), [null, 'work-board']);
  joins(lab, a, c);
  splits(lab, a, 'a', 'a2');
  // It was said of the two, and they are still one.
  assert.deepEqual(all(lab.get(b)), [b, 'Ben Berg', null, 'work-board', ['b', 'c']]);
  splits(lab, b, 'c');
  assert.deepEqual(all(lab.get(b)), [b, 'Ben Berg', 'investor', 'work-board', ['b']]);
  assert.deepEqual(all(lab.get(c)), [c, 'Cleo Moss', 'friend', 'work-friend', ['c']]);
});

test('people.split: whoever was parted from several is another one than each of them, for a card too', async (t) => {
  const { lab, a, b, c } = await three(t);
  for (const id of [b, c]) joins(lab, a, id);
  splits(lab, a, 'b', 'c');
  splits(lab, b, 'c');
  for (const [one = '', other = ''] of [
    [a, b],
    [a, c],
    [b, c],
    [c, a],
  ])
    assert.equal(
      lab.p.read((r) => lab.people.areApart(r, one, other)),
      true,
    );
});

test('people.states: any change of what a join or a split goes by is another state, in whichever record it stands', async (t) => {
  const { lab, a, b, c } = await three(t);
  joins(lab, a, b);
  joins(lab, a, c);
  lab.p.tx((x) => lab.people.pinVoice(x, a, 'work-board'));
  lab.p.tx((x) => lab.people.give(x, a, mail('late')));
  const state = stateOf(lab, a);
  assert.equal(stateOf(lab, a), state);
  /** Changes it, looks, and takes it back. */
  const isOther = (what: string, sql: string, ...values: (string | number | null)[]): void => {
    const undo = new Error('undo');
    assert.throws(
      () =>
        lab.p.tx((x) => {
          assert.equal(Number(x.prepare(sql).run(values).changes), 1, what);
          const now = lab.people.states(x, [who(lab.people.get(x, WORK, a))]).get(a);
          assert.notEqual(now, state, what);
          throw undo;
        }),
      undo,
    );
  };
  const others: Record<string, string | number> = {
    ...{ name: 'Another', handles: '["z@post.example"]', audience: 'family', audience_confirmed: 0 },
    ...{ voice_pin: 'work-other', origin: 'imported', origin_before_card: 'untrusted' },
    ...{ card_names: '{"x":"Y"}', labels: JSON.stringify({ privateSources: ['x'] }), merged_into: c },
  };
  // Which rows there are is told by their ids, and what the one at hand was stands beside what holds of all.
  const not = ['id', 'space', 'kind', 'created_at', 'own_record', 'join_state'];
  const columns = lab.p.read((r) => r.prepare("SELECT name FROM pragma_table_info('entities')").all());
  assert.deepEqual(
    columns
      .map((x) => String(x['name']))
      .filter((x) => !not.includes(x))
      .sort(),
    Object.keys(others).sort(),
    'a new column is an input, or stands above with a reason',
  );
  for (const [column, value] of Object.entries(others))
    isOther(`${column} of one who was joined`, `UPDATE entities SET ${column} = ? WHERE id = ?`, value, b);

  const row = lab.p.read((r) =>
    r.prepare('SELECT own_record, join_state FROM entities WHERE id = ?').get([a]),
  );
  let fields = 0;
  for (const column of ['own_record', 'join_state']) {
    const record = JSON.parse(String(row?.[column])) as Record<string, unknown>;
    for (const [field, value] of Object.entries(record)) {
      fields += 1;
      const other = Array.isArray(value)
        ? changed(field, value)
        : typeof value === 'object'
          ? { x: 'y' }
          : 'z';
      isOther(
        `${column}: ${field}`,
        `UPDATE entities SET ${column} = json_set(${column}, ?, json(?)) WHERE id = ?`,
        ...[`$.${field}`, JSON.stringify(other), a],
      );
    }
  }
  assert.ok(fields >= 11, String(fields));
});
const changed = (field: string, all_: unknown[]): unknown[] =>
  field === 'of' ? all_.toReversed() : field === 'handles' ? ['z@post.example'] : [...all_, 'z'].slice(-1);

test('people.states: whose word a name is counts, also where the name and the addresses stay the same', async (t) => {
  const lab = await peopleStart(t);
  const kim = lab.make('Kim Vale', [mail('kim')], 'work', 'agent').entityId;
  const other = lab.make('K. Vale', [mail('other')], 'work', 'agent').entityId;
  const before = stateOf(lab, kim);
  assert.equal(reads(lab, card('c', 'Kim Vale', 'kim')).entityId, kim);
  assert.notEqual(stateOf(lab, kim), before);
  // For the name of both depends on it.
  assert.equal(joins(lab, other, kim).name, 'Kim Vale');
});

test('people.forgotten: a join of two whom the owner knows outlasts the book that knew one of them too', async (t) => {
  const lab = await peopleStart(t);
  const a = lab.make('Dana Reed', [mail('dana')]).entityId;
  const b = lab.make('Ben Holt', [mail('ben')]).entityId;
  reads(lab, card('c', 'Ben Holt', 'ben', 'quokka'));
  joins(lab, a, b);
  forgets(lab);
  assert.deepEqual(all(lab.get(b)), [a, 'Dana Reed', null, null, ['ben', 'dana']]);
  // Whichever of the two the owner picks.
  for (const picked of ['dana', 'ben']) {
    splits(lab, a, picked);
    assert.deepEqual(
      [all(lab.get(a)), all(lab.get(b))],
      [
        [a, 'Dana Reed', null, null, ['dana']],
        [b, 'Ben Holt', null, null, ['ben']],
      ],
      picked,
    );
    joins(lab, a, b);
  }
});

test('people.forgotten: of several who are one only those go whom nothing else knows, also the one at hand', async (t) => {
  const lab = await peopleStart(t);
  const a = reads(lab, card('c', 'Quokka Reed', 'quokka')).entityId;
  const [b, c] = [lab.make('Ben Holt', [mail('b')]).entityId, lab.make('Ben', [mail('c')]).entityId];
  lab.says(b, 'friend');
  for (const id of [b, c]) joins(lab, a, id);
  assert.equal(lab.get(b)?.entityId, a);
  forgets(lab);
  // The others are still one, and whoever asks for the one who went finds them.
  assert.deepEqual(all(lab.get(a)), [b, 'Ben Holt', 'friend', null, ['b', 'c']]);
  assert.deepEqual([lab.get(b)?.entityId, lab.get(c)?.entityId], [b, b]);
  const rows = lab.p.read((r) => r.prepare('SELECT * FROM entities').all());
  assert.doesNotMatch(JSON.stringify(rows), /quokka|acc_/i);
  splits(lab, b, 'c');
  assert.deepEqual(all(lab.get(c)), [c, 'Ben', null, null, ['c']]);
});
