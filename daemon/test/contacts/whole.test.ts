import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../src/connections/types.ts';
import { GoogleContacts } from '../../src/connectors/contacts/google.ts';
import { GraphContacts } from '../../src/connectors/contacts/graph.ts';
import { XinuError } from '../../src/errors.ts';

// Whether a book was read whole (R-633), at the two services that answer in JSON: every service by everything that can be
// wrong with an answer, for a search and for the groups alike. A server of CalDAV stands in `books.test.ts`.

const signedIn = { claims: () => ({ email: 'sam@post.example' }) } as unknown as Credentials;
type Answers = (path: string, query: Record<string, unknown>) => JsonObject;
const DANA = 'dana@acorn.example';

interface Service {
  backend: (answers: Answers) => GoogleContacts | GraphContacts;
  isPeople: (path: string) => boolean;
  list: string;
  next: string;
  card: (o?: JsonObject) => JsonObject;
  /** A card with these instead of its addresses, or of its numbers. */
  mails: (v: JsonObject[] | string) => JsonObject;
  phones: (v: JsonObject[] | string) => JsonObject;
  mail: (value: string | number | undefined) => JsonObject;
}
const own = { metadata: { source: { type: 'CONTACT' } } };
const reader = (answers: Answers) => ({
  json: (_: Credentials, path: string, query: Record<string, unknown> = {}) =>
    Promise.resolve().then(() => answers(path, query)),
});
const SERVICES: Record<'google' | 'microsoft', Service> = {
  google: {
    backend: (a) => new GoogleContacts(reader(a)),
    isPeople: (path) => path.endsWith('/connections'),
    ...{ list: 'connections', next: 'nextPageToken' },
    card: (o = {}) => ({
      ...{ resourceName: 'people/c1', names: [{ displayName: 'Dana Reed' }] },
      ...{ emailAddresses: [{ value: DANA, ...own }], ...o },
    }),
    mails: (v) => ({ emailAddresses: v }),
    phones: (v) => ({ phoneNumbers: v }),
    mail: (value) => ({ ...own, ...(value === undefined ? {} : { value }) }),
  },
  microsoft: {
    backend: (a) => new GraphContacts(reader(a)),
    isPeople: (path) => path.endsWith('/me/contacts'),
    ...{ list: 'value', next: '@odata.nextLink' },
    card: (o = {}) => ({
      ...{ id: 'c1', displayName: 'Dana Reed', emailAddresses: [{ address: DANA }], ...o },
    }),
    mails: (v) => ({ emailAddresses: v }),
    phones: (v) => ({ businessPhones: v }),
    mail: (value) => ({ name: 'Dana', ...(value === undefined ? {} : { address: value }) }),
  },
};
/** What the first page says, whether that is the whole book, and who is found in it. */
const CASES: [string, (s: Service) => JsonObject, boolean, number][] = [
  ['clear', (s) => ({ [s.list]: [s.card()] }), true, 1],
  ['the owner has left an address empty', (s) => ({ [s.list]: [s.card(s.mails([s.mail('')]))] }), true, 1],
  ['partial: no more can be asked for', (s) => ({ [s.list]: [s.card()], [s.next]: 7 }), false, 1],
  ['malformed: a record that is none', (s) => ({ [s.list]: [s.card(), null] }), false, 1],
  ['malformed: a list that is none', (s) => ({ [s.list]: 'dana' }), false, 0],
  [
    'malformed: an address without its words',
    (s) => ({ [s.list]: [s.card(s.mails([s.mail(undefined)]))] }),
    false,
    0,
  ],
  ['malformed: an address that is a number', (s) => ({ [s.list]: [s.card(s.mails([s.mail(7)]))] }), false, 0],
  ['malformed: numbers that are none', (s) => ({ [s.list]: [s.card(s.phones([{}]))] }), false, 0],
];

for (const [name, s] of Object.entries(SERVICES)) {
  for (const [what, first, isWhole, people] of CASES)
    test(`contacts.whole, ${what}: ${name}`, async () => {
      const b = s.backend((path) => (s.isPeople(path) ? first(s) : name === 'google' ? {} : { value: [] }));
      const [book, groups] = [await b.book(signedIn), await b.groups(signedIn)];
      assert.deepEqual([book.all, book.cards.length], [isWhole, people]);
      // A permission about a group stands on the same book as a search.
      assert.deepEqual([groups.all, groups.cards], [book.all, book.cards]);
    });
  test(`contacts.whole, lost: a page that never comes is no smaller book: ${name}`, async () => {
    const b = s.backend((path, query) => {
      if (!s.isPeople(path) && path !== 'https://graph.microsoft.com/more')
        return name === 'google' ? {} : { value: [] };
      if (query['pageToken'] !== undefined || path.startsWith('https:'))
        throw new XinuError('timeout', 'nothing came');
      return {
        [s.list]: [s.card()],
        [s.next]: name === 'google' ? 'more' : 'https://graph.microsoft.com/more',
      };
    });
    await assert.rejects(b.book(signedIn));
    await assert.rejects(b.groups(signedIn));
  });
}

test('contacts.whole, moved: whoever is in a folder within a folder is in the book: microsoft', async () => {
  const s = SERVICES.microsoft;
  const b = s.backend((path) => {
    if (path.endsWith('/me/contactFolders')) return { value: [{ id: 'outer', displayName: 'Work' }] };
    if (path.endsWith('/outer/childFolders')) return { value: [{ id: 'inner', displayName: 'Team' }] };
    return { value: path.endsWith('/inner/contacts') ? [s.card()] : [] };
  });
  const [book, groups] = [await b.book(signedIn), await b.groups(signedIn)];
  assert.deepEqual([book.all, book.cards.map((c) => c.emails)], [true, [[DANA]]]);
  assert.deepEqual(
    groups.groups.map((g) => [g.name, g.members.size]),
    [
      ['Work', 0],
      ['Team', 1],
    ],
  );
});

test('contacts.whole, only what the owner has written is in it: google', async () => {
  const s = SERVICES.google;
  const asked: Record<string, unknown>[] = [];
  let extra: JsonObject = { value: 'dana@profile.example', metadata: { source: { type: 'PROFILE' } } };
  const b = s.backend((path, query) => {
    if (!s.isPeople(path)) return {};
    asked.push(query);
    return { connections: [s.card({ emailAddresses: [{ value: DANA, ...own }, extra] })] };
  });
  const [book, groups] = [await b.book(signedIn), await b.groups(signedIn)];
  assert.deepEqual([book.all, book.cards[0]?.emails, groups.cards], [true, [DANA], book.cards]);
  assert.ok(asked.every((q) => q['sources'] === 'READ_SOURCE_TYPE_CONTACT'));
  // Of whom an address is that has no source nobody knows. It finds somebody, and proves nothing.
  extra = { value: 'dana@nowhere.example' };
  const unknown = await b.book(signedIn);
  assert.deepEqual([unknown.all, unknown.cards[0]?.emails.length], [false, 2]);
});
