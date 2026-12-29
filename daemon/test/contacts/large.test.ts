import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import { AddressGroups } from '../../src/connectors/contacts/groups.ts';
import type { ContactCard, ContactsBackend, GroupBook } from '../../src/connectors/contacts/types.ts';
import { cardRef } from '../../src/memory/people-handles.ts';
import { ownersWords } from '../../src/tools/contacts/said-audience.ts';
import { calendarStart, factsOf } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { WORK, peopleStart } from '../support/people-start.ts';

// Ten thousand people. The store has one writer, so whatever holds it for long stops every conversation (R-633). What is
// measured here stands beside its limit there. The limits are far above what a run takes, for a machine that is busy.

const MANY = 10_000;
const HOLDS_MS = 2_000;
const BOOK = `acc_${'0'.repeat(25)}1`;
const cardAt = (n: number): ContactCard => ({
  ...{ id: `c${n}`, name: `Guest Number${n}`, phones: [] },
  emails: [`guest${n}@post.example`],
});
function timed<T>(t: TestContext, what: string, most: number, fn: () => T): T {
  const from = performance.now();
  const out = fn();
  const ms = performance.now() - from;
  t.diagnostic(`${what}: ${ms.toFixed(0)} ms`);
  assert.ok(ms < most, `${what} took ${ms.toFixed(0)} ms, and ${most} is the most`);
  return out;
}

test('contacts.large: ten thousand people who are known do not hold the store', async (t) => {
  const { p, people } = await peopleStart(t);
  const all = Array.from({ length: MANY }, (_, n) => cardAt(n));
  p.tx((x) => {
    const put = x.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, card_names, created_at)
       VALUES (?, 'work', 'person', ?, ?, 0, 'imported', ?, '{}', ?)`,
    );
    for (const [n, c] of all.entries())
      put.run([
        ...[`ent_${String(n).padStart(26, '0')}`, c.name],
        JSON.stringify([{ kind: 'email', value: c.emails[0] ?? '', from: [cardRef(BOOK, c.id)] }]),
        JSON.stringify({ spaces: ['work'], private: true, untrusted: false, privateSources: [BOOK] }),
        n,
      ]);
  });
  const book = new Map(all.map((c) => [cardRef(BOOK, c.id), c]));
  const from = { ...WORK, account: BOOK };
  timed(t, 'the whole book looked at again', HOLDS_MS, () =>
    p.tx((x) => {
      people.refresh(x, from, (refs) => new Map([...book].filter(([ref]) => refs.has(ref))), true);
    }),
  );
  // As many as one search takes in of one book.
  timed(t, 'fifty cards', HOLDS_MS, () =>
    p.tx((x) => {
      for (const c of all.slice(5000, 5050)) assert.ok(people.ofCard(x, from, c).person !== null);
    }),
  );
  assert.equal(p.read((r) => people.all(r, WORK)).length, MANY);
});

test('contacts.large: five thousand who are called the same are a few, and it is said how many more there are', async (t) => {
  const x = await calendarStart(t);
  await x.linkBook('google', sam);
  const book = x.book(sam);
  book.page = 1000;
  for (let n = 0; n < 5000; n += 1)
    book.people.push({ name: 'Robin Reed', mails: [`robin${n}@post.example`] });
  const people = x.port('people');
  const refresh = people.refresh.bind(people);
  let scans = 0;
  t.mock.method(people, 'refresh', (...args: Parameters<typeof refresh>) => {
    refresh(...args);
    const [tx] = args;
    const prepare = tx.prepare.bind(tx);
    t.mock.method(tx, 'prepare', (sql: string) => {
      if (sql.includes('own_record') && sql.includes("= '[]'")) scans++;
      return prepare(sql);
    });
  });
  const c = factsOf(await x.alone('search', { query: 'robin', limit: 5 }, 'contacts'));
  assert.deepEqual([(c['people'] as unknown[]).length, c['more']], [5, 4995]);
  assert.equal(x.read((r) => r.prepare('SELECT count(*) AS n FROM entities').get())?.['n'], 50);
  assert.equal(scans, 1, `addressless people read ${scans} times`);
});

test('contacts.batch: six messages of context need one reading of the words of a run', async (t) => {
  const { p } = await peopleStart(t);
  const w = await p.atWork({ words: 'The first' });
  const words = Array.from({ length: 10 }, (_, n) => `Message ${n}`);
  for (const text of words) p.say(w.run.threadId, text);
  w.ctx.commit((tx) => void w.ctx.takeInputs(tx));
  let reads = 0;
  const found = p.read((r) =>
    ownersWords(
      {
        prepare(sql: string) {
          if (sql.includes('m.blocks')) reads++;
          return r.prepare(sql);
        },
      },
      w.run.id,
      'Message 9',
    ),
  );
  assert.deepEqual(found?.said, words.slice(-6));
  assert.equal(reads, 1);
  await w.end();
});

test('contacts.large: who is in a group of ten thousand is worked out once for each reading', async (t) => {
  const x = await calendarStart(t);
  const account = await x.linkBook('google', sam);
  const cards = Array.from({ length: MANY }, (_, n) => cardAt(n));
  const book: GroupBook = {
    ...{ all: true, cards },
    groups: [{ id: 'g1', name: 'Guests', members: new Set(cards.map((c) => c.id)), ownersAlone: true }],
  };
  const backend: Pick<ContactsBackend, 'stamp' | 'groups'> = {
    stamp: () => Promise.resolve(null),
    groups: () => Promise.resolve(book),
  };
  const groups = new AddressGroups({
    ...{ clock: x.clock, store: () => x.f.host?.store ?? assert.fail('it does not run') },
    mask: (text) => ({ text, codes: 0, links: 0, all: 0 }),
    contacts: { at: (_, work) => work(backend as ContactsBackend, {} as Credentials) },
  });
  await groups.read(account);
  // Twenty permissions about it, each of which is asked several times for one message.
  timed(t, 'a hundred questions about the group', HOLDS_MS, () =>
    x.read((r) => {
      for (let n = 0; n < 100; n += 1) {
        const now = groups.now(r, account, 'Guests');
        assert.equal(typeof now === 'string' ? now : now.reached.size, MANY);
      }
    }),
  );
});
