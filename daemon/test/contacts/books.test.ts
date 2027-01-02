import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Called } from '../../src/tools/types.ts';
import { type CalendarTest, calendarStart, factsOf, textOf } from '../support/calendar-start.ts';
import { davStart } from '../support/dav-start.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import type { CalendarProvider } from '../support/fake-calendar/index.ts';
import { inTime } from '../support/mcp-start.ts';

// What an address book said, as far as it was read, and what may be made of it when it was not read whole.

const LATER = 16 * 60_000;
const search = (x: CalendarTest, query: string, more: JsonObject = {}): Promise<Called> =>
  x.alone('search', { query, ...more }, 'contacts');
const peopleIn = (c: Called): JsonObject[] => factsOf(c)['people'] as JsonObject[];
/** Their addresses, and of each whether it is said to be one of before. */
const addresses = (p: JsonObject | undefined): Record<string, boolean> =>
  Object.fromEntries(
    ((p?.['handles'] ?? []) as JsonObject[]).map((h) => [h['value'] as string, h['note'] !== undefined]),
  );
/** The same of all who were found together: an address that was replaced can stay with somebody of its own. */
const noted = (c: Called): Record<string, boolean> =>
  Object.assign({}, ...peopleIn(c).map(addresses)) as Record<string, boolean>;
const incomplete = (c: Called): string => JSON.stringify(factsOf(c)['incomplete'] ?? null);
const both = (name: string, fn: (x: CalendarTest, p: CalendarProvider) => Promise<void>): void => {
  for (const p of ['google', 'microsoft'] as const)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await calendarStart(t);
      await x.linkBook(p, sam);
      await fn(x, p);
    });
};

// -- Not read whole

test('contacts.whole: a card that the server does not give takes no address from anybody', async (t) => {
  const { x, dav, connect } = await davStart(t);
  const book = dav.book();
  for (const name of ['Ada', 'Ben', 'Cleo'])
    dav.card(book, `${name}.vcf`, `FN:${name} Guest`, `EMAIL:${name.toLowerCase()}@post.example`);
  await connect('dav_contacts');
  assert.equal(peopleIn(await search(x, 'guest')).length, 3);
  const cleo = book.files.get('Cleo.vcf') ?? assert.fail();
  for (const odd of ['silent', 'empty', 'elsewhere', 'unmarked', 'hollow'] as const) {
    cleo.odd = odd;
    book.version += 1;
    await x.clock.advance(LATER);
    const part = await search(x, 'cleo');
    assert.deepEqual(addresses(peopleIn(part)[0]), { 'cleo@post.example': false }, odd);
    assert.match(incomplete(part), /was not read whole/, odd);
    // The server says that nothing was changed since, and still the rest of the book is asked for.
    delete cleo.odd;
    await x.clock.advance(61_000);
    const whole = await search(x, 'cleo');
    assert.equal(incomplete(whole), 'null', odd);
    assert.deepEqual(addresses(peopleIn(whole)[0]), { 'cleo@post.example': false }, odd);
  }
  // A card that is gone is another thing.
  book.files.delete('Cleo.vcf');
  book.version += 1;
  await x.clock.advance(LATER);
  const gone = await search(x, 'cleo');
  assert.deepEqual([addresses(peopleIn(gone)[0]), incomplete(gone)], [{ 'cleo@post.example': true }, 'null']);
});

both('contacts.whole: a page that nobody can read is not an empty book', async (x) => {
  x.book(sam).people.push({ name: 'Dana Reed', mails: ['dana@acorn.example'] });
  await search(x, 'dana');
  const list = (body: JsonObject): string => ('value' in body ? 'value' : 'connections');
  const first = (body: JsonObject): JsonObject => (body[list(body)] as JsonObject[])[0] ?? {};
  for (const [what, spoiled] of [
    ['a record that is none', () => [null]],
    ['a list that is none', () => ({ dana: true })],
    [
      'a card without an id',
      (b: JsonObject) => [{ ...first(b), id: 7, resourceName: 7, emailAddresses: [] }],
    ],
    ['addresses that are none', (b: JsonObject) => [{ ...first(b), emailAddresses: 'dana@acorn.example' }]],
    ['an address that is none', (b: JsonObject) => [{ ...first(b), emailAddresses: [null] }]],
    [
      'an address without its words',
      (b: JsonObject) => [{ ...first(b), emailAddresses: [{ name: 'Dana' }] }],
    ],
  ] as [string, (b: JsonObject) => unknown][]) {
    x.calendars.spoils = (one, body) =>
      /connections$|\/contacts$/.test(one.path)
        ? { ...body, [list(body)]: spoiled(body) as JsonObject[] }
        : body;
    await x.clock.advance(LATER);
    const c = await search(x, 'dana');
    assert.deepEqual(addresses(peopleIn(c)[0]), { 'dana@acorn.example': false }, what);
    assert.match(incomplete(c), /was not read whole/, what);
  }
  x.calendars.spoils = null;
  await x.clock.advance(LATER);
  assert.equal(incomplete(await search(x, 'dana')), 'null');
  // Whoever is really gone from it is gone.
  x.book(sam).people.splice(0);
  await x.clock.advance(LATER);
  assert.deepEqual(addresses(peopleIn(await search(x, 'dana'))[0]), { 'dana@acorn.example': true });
});

// -- Read early and told late

test('contacts.order: a search that waited long brings no old address back', async (t) => {
  const x = await calendarStart(t);
  await x.linkBook('google', alex);
  const slow = await x.linkBook('microsoft', sam);
  const card = { name: 'Nora Vale', mails: ['nora.old@post.example'] };
  x.book(alex).people.push(card);
  await search(x, 'nora');
  // The first book is still taken as it was read, and the second one is read anew, for nobody of that name was in it.
  await x.clock.advance(LATER - 65_000);
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  let waits = (): void => undefined;
  const isWaiting = new Promise<void>((resolve) => (waits = resolve));
  x.calendars.before = (one) => {
    if (one.provider !== 'microsoft') return Promise.resolve();
    waits();
    return held;
  };
  const w = await x.atWork();
  const early = x.begin(w, 'search', { query: 'nora' }, 'contacts');
  await isWaiting;

  // The card is put right, and somebody else finds it so while the first one still waits for the other book.
  card.mails.splice(0, 1, 'nora@post.example');
  x.tx((tx) => tx.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([slow]));
  await x.clock.advance(10_000);
  assert.equal(noted(await search(x, 'nora'))['nora@post.example'], false);
  release();
  const late = await inTime(x, early);
  for (const c of [late, await search(x, 'nora')]) {
    const said = noted(c);
    assert.equal(said['nora@post.example'], false, textOf(c));
    assert.notEqual(said['nora.old@post.example'], false, textOf(c));
  }
});

// -- How many there are

test('contacts.more: a search for one says that there is another of that name, and the name invites neither', async (t) => {
  const x = await calendarStart(t);
  await x.linkBook('google', alex);
  const calendar = await x.link('microsoft', sam);
  x.book(alex).people.push(
    { name: 'Robin Reed', mails: ['robin@acorn.example'] },
    { name: 'Robin Reed', mails: ['robin@firm.example'] },
  );
  const one = factsOf(await search(x, 'robin', { limit: 1 }));
  assert.deepEqual([(one['people'] as unknown[]).length, one['more']], [1, 1]);
  assert.match(one['moreNote'] as string, /More match/);
  const event = { account: calendar, title: 'Plans', start: { at: '2027-01-18T11:00' } };
  const c = await x.alone('create', { ...event, attendees: ['Robin Reed'] });
  assert.deepEqual([c.isError, c.wait], [true, undefined], textOf(c));
  assert.match(textOf(c), /ambiguous_target/);
});

test('contacts.more: whoever is called the same in another book is found with them', async (t) => {
  const x = await calendarStart(t);
  await x.linkBook('google', alex);
  await x.linkBook('microsoft', sam);
  x.book(alex).people.push({ name: 'Robin Reed', mails: ['robin@acorn.example'] });
  x.book(sam).people.push({ name: 'robin reed', mails: ['robin@firm.example'] });
  const c = await search(x, 'robin@acorn.example');
  assert.deepEqual(
    peopleIn(c)
      .flatMap((p) => Object.keys(addresses(p)))
      .sort(),
    ['robin@acorn.example', 'robin@firm.example'],
  );
});

test('contacts.more: a word that half the book begins with takes in a few, and says how many more there are', async (t) => {
  const x = await calendarStart(t);
  await x.linkBook('google', sam);
  for (let n = 0; n < 45; n += 1)
    x.book(sam).people.push({ name: `Guest Number${n}`, mails: [`guest${n}@post.example`] });
  const c = factsOf(await search(x, 'guest', { limit: 5 }));
  assert.deepEqual([(c['people'] as unknown[]).length, c['more']], [5, 40]);
  const rows = x.read((r) => r.prepare('SELECT count(*) AS n FROM entities').get());
  assert.equal(rows?.['n'], 20);
});
