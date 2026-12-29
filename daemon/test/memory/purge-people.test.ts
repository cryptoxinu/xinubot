import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { putNotice } from '../../src/engine/health.ts';
import { type ContactCard, StoredPeople, handleFrom } from '../../src/memory/people.ts';
import { columnsWith, traces } from '../support/canary.ts';
import { FakeLedger } from '../support/fake-ledger.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const ACCOUNT = `acc_${'0'.repeat(25)}1`;
const OTHER = `acc_${'0'.repeat(25)}2`;
const WORK = { space: 'work' };
const card = (id: string, name: string, ...emails: string[]): ContactCard => ({
  ...{ id, name, phones: [] },
  emails: emails.map((x) => `${x}@post.example`),
});

async function begun(t: TestContext) {
  const ledger = new FakeLedger();
  const x = await memoryStart(t, {
    extend: (h) => {
      ledger.extend(h);
    },
  });
  const people = new StoredPeople({
    ...{ clock: x.clock, newId: x.e.newId, own: () => [], divided: () => undefined },
  });
  const knows = (name: string, address: string): string =>
    x.tx((tx) => {
      const p = people.ensure(tx, WORK, handleFrom(`${address}@post.example`), name, 'owner');
      return p?.entityId ?? assert.fail('this is the owner');
    });
  const reads = (account: string, c: ContactCard): string =>
    x.tx((tx) => people.ofCard(tx, { ...WORK, account }, c)).person?.entityId ?? assert.fail('nobody');
  const all = () => x.store.readTx((r) => people.all(r, WORK));
  return { x, people, knows, reads, all };
}
test('people.restart: a name given after a split survives a manual join and a restart', async (t) => {
  const { x, people, knows, reads } = await begun(t);
  const original = knows('Nora Falk', 'falk');
  const into = knows('Nora Lind', 'lind');
  const address = handleFrom('other@post.example');
  x.tx((tx) => people.give(tx, original, address));
  const other = x.tx((tx) => people.split(tx, original, [address])).entityId;
  assert.equal(reads(ACCOUNT, card('other', 'Cleo Moss', 'other')), other);
  x.tx((tx) => people.merge(tx, into, other, 'owner'));
  const names = () =>
    x.store.readTx((r) => r.prepare('SELECT name, card_names FROM entities WHERE id = ?').get([other]));
  const before = names();
  assert.equal(before?.['name'], 'Cleo Moss');
  assert.match(String(before?.['card_names']), /Cleo Moss/);
  await x.crash();
  assert.deepEqual(names(), before);
  assert.equal(x.tx((tx) => people.split(tx, into, [address])).name, 'Cleo Moss');
});

async function forget(x: MemoryTest, ...refs: string[]): Promise<void> {
  const p = x.port('purger');
  const g = await p.gather(refs);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
}

test('purge.people_split: the former name in the history goes with the person split off', async (t) => {
  const { x, people, knows } = await begun(t);
  const into = knows('Nora Lind', 'lind');
  const other = knows('Nora Falk', 'other');
  knows('Nora Falk', 'falk');
  x.tx((tx) => people.merge(tx, into, other, 'owner'));
  x.tx((tx) => people.split(tx, into, [handleFrom('other@post.example')]));
  const history = () =>
    x.store.readTx((r) =>
      r
        .prepare(
          "SELECT after ->> '$.formerName' AS name FROM memory_audit WHERE op = 'people_split' AND target = ?",
        )
        .get([into]),
    );
  assert.equal(history()?.['name'], 'Nora Falk');
  await forget(x, other);
  assert.equal(history(), undefined);
});

/** The row that a change of the calendar leaves for its Undo. */
function undoRow(x: MemoryTest, title: string, account = ACCOUNT): string {
  const kept = { act: 'update', account, before: { title, location: `${title} hall` }, after: {}, title };
  const threadId = x.chat();
  const labels = { ...NO_LABELS, private: true, privateSources: [account] };
  return x.tx((tx) => {
    const id = putNotice(tx, {
      ...{ code: 'calendar_changed', text: `“${title}” was moved.`, threadId, labels },
      actions: ['undo', 'ack'],
    });
    tx.prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)').run([
      ...[account, `card:${String(id)}`, JSON.stringify(kept), x.clock.now()],
    ]);
    return String(id);
  });
}

test('purge.people: what a forgotten address book said of somebody goes, and what the owner knew of them stays', async (t) => {
  const { x, people, knows, reads, all } = await begun(t);
  const dana = knows('Dana Reed', 'dana');
  reads(ACCOUNT, card('c1', 'Dana Reed', 'dana', 'quokkatown'));
  // The owner knew both of these, so neither goes. What the first one was by themself holds an address of the card all the same.
  const same = knows('Dana R.', 'dana.r');
  x.tx((tx) => people.merge(tx, dana, same, 'owner'));
  const [one, two] = [
    reads(ACCOUNT, card('c2', 'Dana Quokkatown', 'd.quokkatown')),
    reads(ACCOUNT, card('c3', 'Kim Quokkatown', 'kim')),
  ];
  const three = reads(ACCOUNT, card('c4', 'K. Quokkatown', 'k.quokkatown'));
  x.tx((tx) => people.merge(tx, dana, one, 'owner'));
  x.tx((tx) => people.merge(tx, two, three, 'owner'));
  reads(OTHER, card('c1', 'Ben Holt', 'ben'));
  // As a join of before CHANGES 1370 was noted, with the names and addresses of both.
  x.tx((tx) => {
    const kept = (address: string) => ({
      ...{ name: 'K. Quokkatown', audience: null, audienceConfirmed: false, voicePin: null },
      handles: [{ kind: 'email', value: `${address}@post.example`, from: [`${ACCOUNT}/c4`] }],
    });
    tx.prepare(
      `INSERT INTO memory_audit (id, op, target, before, after, origin, created_at)
       VALUES ('mad_older', 'people_join', ?, ?, ?, 'owner', 1)`,
    ).run([
      ...[dana, JSON.stringify({ into: kept('quokkatown'), from: { id: one, ...kept('d.quokkatown') } })],
      JSON.stringify(kept('quokkatown')),
    ]);
  });
  undoRow(x, 'Quokkatown');
  // Beside a permission of another account, the digests of people of this book.
  x.tx((tx) =>
    tx
      .prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)')
      .run([
        ...[OTHER, 'group:grt_1', JSON.stringify({ group: 'g', book: ACCOUNT, known: ['d1'] })],
        x.clock.now(),
      ]),
  );
  const places = columnsWith(x).map((c) => c.split(':')[0]);
  for (const place of [
    ...['entities.name', 'entities.handles', 'entities.own_record'],
    ...['memory_audit.before', 'cursors.position'],
  ])
    assert.ok(places.includes(place), place);

  await forget(x, `from:${ACCOUNT}`);
  assert.deepEqual(columnsWith(x), []);
  assert.deepEqual(traces(x.dir.root), []);
  assert.deepEqual(
    x.store.readTx((r) => r.prepare("SELECT 1 FROM cursors WHERE stream GLOB 'group:*'").all()),
    [],
  );
  assert.deepEqual(
    all()
      .filter((p) => p.name !== '')
      .map((p) => [p.name, p.handles.map((h) => h.value)]),
    [
      ['Ben Holt', ['ben@post.example']],
      ['Dana Reed', ['dana@post.example', 'dana.r@post.example']],
    ],
  );
  assert.equal(x.store.readTx((r) => people.find(r, WORK, 'Dana'))[0]?.entityId, dana);
});

test('purge.people: two whom the owner knows and has joined are the same two after a book is forgotten', async (t) => {
  for (const picked of ['dana', 'ben']) {
    const { x, people, knows, reads } = await begun(t);
    const [dana, ben] = [knows('Dana Reed', 'dana'), knows('Ben Holt', 'ben')];
    // One of them has a card too, and nothing in it is new.
    reads(ACCOUNT, card('c1', 'Dana Reed', 'dana'));
    x.tx((tx) => people.merge(tx, dana, ben, 'owner'));
    await forget(x, `from:${ACCOUNT}`);
    x.tx((tx) => people.split(tx, dana, [handleFrom(`${picked}@post.example`)]));
    assert.deepEqual(
      x.store.readTx((r) => [dana, ben].map((id) => people.get(r, WORK, id)?.name)),
      ['Dana Reed', 'Ben Holt'],
      picked,
    );
    assert.deepEqual(
      x.store.readTx((r) => [dana, ben].map((id) => people.get(r, WORK, id)?.handles.map((h) => h.value))),
      [['dana@post.example'], ['ben@post.example']],
      picked,
    );
  }
});

test('purge.people: what another address book has as well stays, whichever of them made the row', async (t) => {
  const { x, people, reads, all } = await begun(t);
  const dana = reads(ACCOUNT, card('c1', 'Dana Reed', 'dana', 'quokkatown'));
  assert.equal(reads(OTHER, card('z1', 'Dana Reed', 'dana', 'reed')), dana);
  // The one calls them so, and the other one otherwise.
  const kim = reads(ACCOUNT, card('c2', 'Kim Quokkatown', 'kim'));
  assert.equal(reads(OTHER, card('z2', 'Kim', 'kim')), kim);
  // The owner has said who may see what, and still nobody but the book has the address.
  const ben = reads(ACCOUNT, card('c3', 'Ben Quokkatown', 'ben.quokkatown'));
  x.tx((tx) => tx.prepare('UPDATE entities SET audience_confirmed = 1 WHERE id = ?').run([ben]));

  await forget(x, `from:${ACCOUNT}`);
  assert.deepEqual(columnsWith(x), []);
  assert.deepEqual(traces(x.dir.root), []);
  const left = (): [string, string[]][] =>
    all()
      .filter((p) => p.name !== '')
      .map((p) => [p.name, p.handles.map((h) => h.value).sort()]);
  assert.deepEqual(left().sort(), [
    ['Dana Reed', ['dana@post.example', 'reed@post.example']],
    ['Kim', ['kim@post.example']],
  ]);
  assert.deepEqual(
    x.store.readTx((r) => [people.get(r, WORK, dana)?.entityId, people.get(r, WORK, kim)?.entityId]),
    [dana, kim],
  );
  await forget(x, `from:${OTHER}`);
  assert.deepEqual(left(), []);
});

test('purge.people: what the button of a card needs goes with the card, and that of another one stays', async (t) => {
  const { x } = await begun(t);
  const [gone, stays] = [undoRow(x, 'Quokkatown'), undoRow(x, 'Dentist')];
  await forget(x, gone);
  assert.deepEqual(columnsWith(x), []);
  assert.deepEqual(
    x.store
      .readTx((r) => r.prepare("SELECT stream FROM cursors WHERE stream LIKE 'card:%'").all())
      .map((r) => r['stream']),
    [`card:${stays}`],
  );
});
