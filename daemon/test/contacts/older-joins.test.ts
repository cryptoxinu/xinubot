import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type Person, type PersonPart, narrowed } from '../../src/memory/people.ts';
import { keepOlderJoins } from '../../src/memory/people-store.ts';
import { WORK, mail, peopleStart } from '../support/people-start.ts';

const BOOK = `acc_${'0'.repeat(25)}1`;
/** All that is said of somebody, their addresses in one order. */
const all = (p: Person | PersonPart | null): unknown[] => [
  ...[p?.entityId, p?.name, p?.audience, p?.voicePin],
  (p?.handles ?? []).map((h) => h.value.replace('@post.example', '')).sort(),
];

/** The two rows and the note as a daemon of before left them, with a voice and an address that came later. */
async function older(t: TestContext) {
  const lab = await peopleStart(t);
  const card = { id: 'c', name: 'B. Holt', emails: ['a@post.example'], phones: [] };
  const read = lab.p.tx((x) => lab.people.ofCard(x, { ...WORK, account: BOOK }, card));
  const a = read.person?.entityId ?? assert.fail('nobody');
  const b = lab.make('Ben', [mail('b')]).entityId;
  lab.says(a, 'colleague');
  lab.says(b, 'friend', 'work-friend');
  const kept = (id: string) =>
    lab.p.read((r) => {
      const x = r.prepare('SELECT * FROM entities WHERE id = ?').get([id]) ?? assert.fail('no row');
      return {
        ...{ audience: x['audience'], audienceConfirmed: x['audience_confirmed'] === 1 },
        ...{ voicePin: x['voice_pin'], name: x['name'], origin: x['origin'], beforeCard: null },
        handles: JSON.parse(String(x['handles'])) as unknown[],
      };
    });
  const [into, from] = [kept(a), kept(b)];
  const after = {
    ...{ ...from, audience: null, audienceConfirmed: false, voicePin: null },
    handles: [...into.handles, ...from.handles],
  };
  lab.p.tx((x) => {
    x.prepare(
      `UPDATE entities SET name = 'Ben', origin = 'owner', audience = NULL, audience_confirmed = 0, handles = ?,
         voice_pin = 'work-team' WHERE id = ?`,
    ).run([JSON.stringify([...after.handles, 'late@post.example']), a]);
    x.prepare('UPDATE entities SET merged_into = ? WHERE id = ?').run([a, b]);
    x.prepare(
      `INSERT INTO memory_audit (id, op, target, before, after, origin, created_at)
       VALUES ('mad_older', 'people_join', ?, ?, ?, 'owner', 1)`,
    ).run([a, JSON.stringify({ into, from: { id: b, ...from } }), JSON.stringify(after)]);
  });
  return { lab, a, b };
}
const NOTES = "DELETE FROM memory_audit WHERE op = 'people_join'";

test('people.older: whoever was joined before is parted by the note of it, also when the note is gone after a start', async (t) => {
  const { lab, a, b } = await older(t);
  const { rest, picked } = lab.p.read((r) => lab.people.parts(r, a, [mail('b')]));
  assert.equal(
    lab.p.tx((x) => keepOlderJoins(x)),
    1,
  );
  lab.p.tx((x) => x.prepare(NOTES).run());
  // The next start finds nothing to do.
  assert.equal(
    lab.p.tx((x) => keepOlderJoins(x)),
    0,
  );
  assert.deepEqual(
    lab.p.read((r) => lab.people.parts(r, a, [mail('b')])),
    { rest, picked },
  );
  assert.deepEqual(all(lab.get(a)), [a, 'Ben', null, 'work-team', ['a', 'b', 'late']]);
  lab.p.tx((x) => lab.people.split(x, a, [mail('b')]));
  assert.deepEqual(all(lab.get(a)), [a, 'B. Holt', 'colleague', 'work-team', ['a', 'late']]);
  assert.deepEqual(all(lab.get(b)), [b, 'Ben', 'friend', 'work-friend', ['b']]);
  assert.deepEqual([rest.isUnsure, picked.isUnsure], [undefined, undefined]);
});

test('people.older: where the note is missing the owner reads that nobody can say what one of them was', async (t) => {
  const { lab, a, b } = await older(t);
  lab.p.tx((x) => x.prepare(NOTES).run());
  lab.p.tx((x) => keepOlderJoins(x));
  const { rest, picked } = lab.p.read((r) => lab.people.parts(r, a, [mail('b')]));
  assert.deepEqual([rest.isUnsure, picked.isUnsure], [true, undefined]);
  // They stay as they are now, and the other one comes back whole all the same.
  assert.deepEqual(all(rest), [a, 'Ben', null, 'work-team', ['a', 'late']]);
  assert.deepEqual(all(picked), [b, 'Ben', 'friend', 'work-friend', ['b']]);
  lab.p.tx((x) => lab.people.split(x, a, [mail('b')]));
  assert.deepEqual([all(lab.get(a)), all(lab.get(b))], [all(rest), all(picked)]);
});

async function transfer(t: TestContext) {
  const { p, people, make, get } = await peopleStart(t);
  const named = (name: string) => p.read((r) => people.find(r, WORK, name).map((x) => x.entityId));
  const names = (id: string) =>
    p.read((r) => people.shown(r, [get(id) ?? assert.fail('nobody')]).get(id)?.joinedNames);
  const lind = make('Nora Lind', [mail('lind')]).entityId;
  const falk = make('Nora Falk', [mail('falk'), mail('new')]).entityId;
  const moss = make('Cleo Moss', [mail('moss')]).entityId;
  // As a daemon of before gave it over: parted, with the name of whoever had it, and joined in one go.
  const id = p.tx((x) => {
    const one = people.split(x, falk, [mail('new')]).entityId;
    x.prepare("UPDATE entities SET name = 'Nora Falk' WHERE id = ?").run([one]);
    people.merge(x, lind, one, 'owner');
    return one;
  });
  return { p, people, make, get, named, names, lind, falk, moss, id };
}

test('people.former: splitting a transferred address keeps its former name out of recent mail choices', async (t) => {
  const { p, people, get, lind, falk, id } = await transfer(t);
  const address = mail('new');
  const { picked } = p.read((r) => people.parts(r, lind, [address]));
  assert.deepEqual([picked.name, picked.formerName], [address.value, 'Nora Falk']);
  assert.deepEqual(p.read((r) => people.parts(r, lind, [mail('lind')])).rest, picked);
  assert.throws(() => p.tx((x) => people.split(x, lind, [address], 'Other Name')), /changed/);
  p.tx((x) => people.split(x, lind, [address]));
  assert.equal(get(id)?.name, address.value);
  const history = p.read((r) =>
    r
      .prepare(
        "SELECT after ->> '$.formerName' AS name FROM memory_audit WHERE op = 'people_split' AND target = ?",
      )
      .get([lind]),
  );
  assert.equal(history?.['name'], 'Nora Falk');
  const matches = p.read((r) => people.find(r, WORK, 'Nora Falk'));
  const chosen = narrowed(matches, (one) => one.handles.map((h) => h.value), { recent: [address.value] });
  assert.deepEqual(
    chosen.map((one) => one.entityId),
    [falk],
  );
});

test('people.former_choice: the owner can take the former name shown on the other side', async (t) => {
  const { p, people, get, lind, id } = await transfer(t);
  p.tx((x) => people.split(x, lind, [mail('lind')], 'Nora Falk'));
  assert.equal(get(id)?.name, 'Nora Falk');
});

test('people.older: a current name wins over the old name of a transferred address without losing the record', async (t) => {
  const { p, people, make, get, named, names, lind, falk, moss, id } = await transfer(t);
  p.tx((x) => people.merge(x, lind, moss, 'owner'));
  // What a stranger called themself is told to nobody as a name.
  const desk = make('Prize Desk', [mail('prize')], 'work', 'untrusted').entityId;
  p.tx((x) => people.merge(x, lind, desk, 'owner'));
  assert.deepEqual([named('Falk'), names(lind)], [[falk], ['Nora Falk', 'Cleo Moss']]);
  const done = (): number => p.tx((x) => keepOlderJoins(x));
  assert.deepEqual([done(), done()], [0, 0], 'neither start rewrites a name');
  assert.deepEqual([named('Falk'), named('Moss'), names(lind)], [[falk], [lind], ['Nora Falk', 'Cleo Moss']]);
  assert.equal(get(id)?.entityId, lind);
  // Somebody who had been one person before, and was parted and joined by hand, has a name of their own.
  p.tx((x) => people.split(x, lind, [mail('moss')]));
  p.tx((x) => people.merge(x, falk, moss, 'owner'));
  assert.deepEqual([done(), named('Moss')], [0, [falk]]);
});
