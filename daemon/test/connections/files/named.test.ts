import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { whoIsNamed as atGoogle, writersIn } from '../../../src/connections/files/google.ts';
import { whoIsNamed as atMicrosoft } from '../../../src/connections/files/microsoft.ts';
import { addressIn } from '../../../src/connections/files/types.ts';
import { itemWords } from '../../../src/policy/item-words.ts';
import { readersIn, sheetKey } from '../../../src/policy/sheet-items.ts';
import { ITEM_KEY } from '../../../src/policy/staging.ts';

const MINE = { type: 'user', role: 'owner', emailAddress: 'sam@example.com' };
const reader = (emailAddress: string): JsonObject => ({ type: 'user', role: 'reader', emailAddress });
const google = (permissions: JsonObject[], more: JsonObject = {}): ReturnType<typeof atGoogle> =>
  atGoogle({ ownedByMe: true, shared: permissions.length > 1, permissions, ...more });

test('named.google: people are named by their addresses, and whatever is no person with an address is open to anybody', () => {
  assert.deepEqual(google([MINE]), { people: [] });
  assert.deepEqual(google([MINE, reader('Max@Example.com'), reader('dana@example.com')]), {
    people: ['dana@example.com', 'max@example.com'],
  });
  const open: [string, JsonObject[], JsonObject?][] = [
    ['a group', [MINE, { type: 'group', role: 'reader', emailAddress: 'team@example.com' }]],
    ['a company', [MINE, { type: 'domain', role: 'reader' }]],
    ['a link', [MINE, { type: 'anyone', role: 'reader' }]],
    ['a person without an address', [MINE, reader('dana@example.com'), { type: 'user', role: 'reader' }]],
    ['its page on the web', [MINE, { ...reader('dana@example.com'), view: 'published' }]],
    ['a shared drive', [MINE], { driveId: 'drive-1' }],
    ['the file of somebody else', [MINE], { ownedByMe: false }],
  ];
  for (const [what, all, more] of open) assert.equal(google(all, more), 'open', what);
  const unknown: [string, ReturnType<typeof atGoogle>][] = [
    ['no list', atGoogle({ ownedByMe: true, shared: true })],
    ['no owner', google([reader('dana@example.com')])],
    ['it is said to be shared, and with nobody', google([MINE], { shared: true })],
    ['nobody says whose it is', atGoogle({ shared: false, permissions: [MINE] })],
  ];
  for (const [what, who] of unknown) assert.equal(who, 'unknown', what);
});

test('named.microsoft: the same of a file in OneDrive, where a link for some people is a link', () => {
  const owner = { roles: ['owner'], grantedToV2: { user: { id: 'u1' } } };
  const to = (grantedToV2: JsonObject, more: JsonObject = {}): JsonObject => ({
    ...{ roles: ['write'], grantedToV2, ...more },
  });
  const dana = { user: { id: 'u2', email: 'Dana@example.com' } };
  const of = (...value: JsonObject[]): ReturnType<typeof atMicrosoft> => atMicrosoft({ value });
  assert.deepEqual(of(owner), { people: [] });
  assert.deepEqual(of(owner, to(dana)), { people: ['dana@example.com'] });
  for (const other of [
    to({ group: { id: 'g1', email: 'team@example.com' } }),
    to({ user: { id: 'u2' } }),
    to(dana, { link: { scope: 'users' } }),
    to(dana, { invitation: { email: 'dana@example.com' } }),
    { roles: ['read'], link: { scope: 'anonymous' } },
  ])
    assert.equal(of(owner, other), 'open', JSON.stringify(other));
  assert.equal(of(to(dana)), 'unknown');
  assert.equal(atMicrosoft({ value: [owner], '@odata.nextLink': 'https://next.example' }), 'unknown');
});

test('named.writers: the versions after a state name who wrote them, by the time or by the version', () => {
  const at = (minute: number): string => `2026-03-01T10:0${minute}:00Z`;
  const v = (n: number, who?: JsonObject): JsonObject => ({
    ...{ id: `v${n}`, modifiedTime: at(n) },
    ...(who === undefined ? {} : { lastModifyingUser: who }),
  });
  const me = { me: true, emailAddress: 'sam@example.com' };
  const dana = { me: false, emailAddress: 'Dana@example.com' };
  const all = [v(1, dana), v(2, me), v(3, dana), v(4, me)];
  const since = (n: number): string => `changed ${Date.parse(at(n))}`;
  for (const state of [since, (n: number): string => `v${n}`]) {
    assert.deepEqual(writersIn(all, state(2)), { people: ['dana@example.com'] });
    assert.deepEqual(writersIn(all, state(3)), { people: [] });
    assert.deepEqual(writersIn(all, state(4)), { people: [] });
    assert.equal(writersIn([...all, v(5)], state(4)), 'open', 'somebody who is not signed in');
    assert.equal(writersIn([...all, v(5, { me: false })], state(4)), 'open', 'nobody says who it was');
  }
  assert.equal(writersIn(all, 'v0'), 'unknown', 'that version is not kept any more');
});

test('named.signed: only a list in order with each address once is one, and the rule names no file', () => {
  assert.deepEqual(readersIn(['a@example.com', 'b@example.com']), ['a@example.com', 'b@example.com']);
  const many = Array.from({ length: 51 }, (_, i) => `p${String(i).padStart(2, '0')}@example.com`);
  for (const wrong of [
    ...[null, undefined, true, 'a@example.com', [], [1], ['example.com'], ['A@example.com'], many],
    ...[
      ['b@example.com', 'a@example.com'],
      ['a@example.com', 'a@example.com'],
    ],
  ])
    assert.equal(readersIn(wrong), null, JSON.stringify(wrong));
  for (const odd of [
    'a b@example.com',
    'a@b@example.com',
    '"a"@example.com',
    'a@example.com, b@example.com',
    'a@',
  ])
    assert.equal(addressIn(odd), null, odd);
  const key = sheetKey({ account: `acc_${'0'.repeat(26)}`, fileId: 'ABC!123' });
  assert.match(key, ITEM_KEY);
  assert.doesNotMatch(key, /ABC/);
  assert.equal(
    itemWords('thing_setting', key, ['dana@example.com', 'max@example.com']),
    'A tracker may follow a sheet that dana@example.com and max@example.com can open too',
  );
  assert.equal(
    itemWords('thing_setting', key, null),
    'A sheet that others can open is not followed any more',
  );
});
