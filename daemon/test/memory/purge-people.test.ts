import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { putNotice } from '../../src/engine/health.ts';
import { type ContactCard, StoredPeople, handleFrom } from '../../src/memory/people.ts';
import { triesModule } from '../../src/tries/module.ts';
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
    modules: [triesModule()],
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

/** What a routine may do without a question, for these people. */
function ordered(x: MemoryTest, slug: string, account: string | null, ...addresses: string[]): void {
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO automations (bot, slug, own_id, file_sha, version, approved_version, approved_digest, enabled, priority,
         provenance, unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro, created_at)
       VALUES ('primary', ?, ?, 'x', 1, 1, 'plan', 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 0, 0, 0)`,
    ).run([slug, slug]);
    tx.prepare(
      `INSERT INTO standing_orders (bot, automation, own_id, digest, tool, operation, account, people, key_id, message_id,
         created_at) VALUES ('primary', ?1, ?1, 'plan', 'mail', 'send', ?2, ?3, 'key', '', 0)`,
    ).run([slug, account, JSON.stringify(addresses.map((a) => `${a}@post.example`))]);
  });
}
const orders = (x: MemoryTest): string[] =>
  x.store.readTx((r) =>
    r
      .prepare('SELECT automation, people FROM standing_orders ORDER BY automation')
      .all()
      .map((o) => `${String(o['automation'])} ${String(o['people'])}`),
  );
const told = (x: MemoryTest): number =>
  x.count("SELECT count(*) FROM cards WHERE json_extract(body, '$.code') = 'order_ended'");

test('purge.people: an order that pays a forgotten person ends, and one that pays somebody else stays', async (t) => {
  const { x, knows } = await begun(t);
  const dana = knows('Dana Quokkatown', 'Quokkatown');
  x.chat();
  for (const [slug, name] of [
    ['hers', 'Dana Quokkatown'],
    ['other', 'City Power'],
  ] as const) {
    ordered(x, slug, null);
    x.store.tx((tx) =>
      tx
        .prepare('UPDATE standing_orders SET only_this = ? WHERE automation = ?')
        .run([JSON.stringify({ pays: { names: [name], minor: 100, currency: 'EUR' } }), slug]),
    );
  }
  await forget(x, dana);
  assert.deepEqual(orders(x), ['other []']);
  assert.ok(
    !JSON.stringify(x.store.readTx((r) => r.prepare('SELECT * FROM standing_orders').all())).includes(
      'Quokka',
    ),
  );
});

test('purge.people: a forgotten person goes out of what the routines may do, and an order for nobody else ends', async (t) => {
  const { x, knows } = await begun(t);
  const dana = knows('Dana Quokkatown', 'Quokkatown');
  knows('Ben Holt', 'ben');
  x.chat();
  ordered(x, 'both', null, 'ben', 'quokkatown');
  ordered(x, 'other', null, 'ben');
  await forget(x, dana);
  assert.deepEqual(orders(x), ['both ["ben@post.example"]', 'other ["ben@post.example"]']);
  assert.equal(told(x), 0, 'each still has somebody');

  const again = knows('Dana Quokkatown', 'quokkatown');
  ordered(x, 'alone', null, 'quokkatown');
  ordered(x, 'alone-too', null, 'quokkatown');
  await forget(x, again);
  // Never one with nobody in it, which would be an order for an act that names nobody.
  assert.deepEqual(orders(x), ['both ["ben@post.example"]', 'other ["ben@post.example"]']);
  assert.equal(told(x), 1, 'one line for both');
  assert.deepEqual(columnsWith(x), []);
});

test('purge.people: with an account goes what the routines were ordered to do by it', async (t) => {
  const { x } = await begun(t);
  ordered(x, 'theirs', ACCOUNT, 'ben');
  ordered(x, 'mine', OTHER, 'ben');
  await forget(x, `from:${ACCOUNT}`);
  assert.deepEqual(orders(x), ['mine ["ben@post.example"]']);
});

test('purge.people: whoever was blocked stays blocked once they are forgotten, and no address of theirs is left', async (t) => {
  const { x, knows } = await begun(t);
  const dana = knows('Dana Quokkatown', 'quokkatown');
  const port = x.port('ownerAttempts');
  const line = x.tx((tx) => {
    const said = { who: 'Dana Quokkatown', address: 'quokkatown@post.example', done: 'Nothing was done.' };
    const id = port.note(tx, { ...said, kind: 'imitator', way: 'mail' });
    port.block(tx, id, true);
    return id;
  });
  const isBlocked = (address: string): boolean =>
    x.store.readTx((r) => port.isBlocked(r, 'mail', `${address}@post.example`));
  await forget(x, dana, line);
  assert.deepEqual([isBlocked('quokkatown'), isBlocked('ben')], [true, false]);
  assert.deepEqual(columnsWith(x), []);
  assert.deepEqual(traces(x.dir.root), []);
});

test('purge.people: no forget touches the PIN, so none locks the owner out or opens their app', async (t) => {
  const { x, knows } = await begun(t);
  x.tx((tx) => {
    tx.prepare("INSERT INTO owner_pin (id, salt, hash, created_at) VALUES (1, 'salt', 'hash', 0)").run();
  });
  await forget(x, knows('Dana Reed', 'dana'), `from:${ACCOUNT}`);
  assert.equal(x.count("SELECT count(*) FROM owner_pin WHERE salt = 'salt' AND hash = 'hash'"), 1);
});
