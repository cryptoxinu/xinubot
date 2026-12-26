import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { queryOf, quoted, whoOpens as atGoogle } from '../../../src/connections/files/google.ts';
import { handsOut, searched, whoOpens as atMicrosoft } from '../../../src/connections/files/microsoft.ts';
import { type CloudQuery, asked, isFileId } from '../../../src/connections/files/types.ts';
import type { Stored } from '../../support/fake-cloud.ts';
import { readQuery } from '../../support/fake-cloud.ts';
import { codeIs } from '../../support/temp-store.ts';

const file = (name: string, trashed = false): Stored => ({
  ...{ id: 'x', name, type: 'application/pdf', body: Buffer.alloc(0), text: '', rev: 1, others: [], trashed },
  ...{ made: '2026-01-01T00:00:00Z', changed: '2026-01-01T00:00:00Z' },
  owner: { name: 'Sam', email: 'sam@home.example' },
});

test('files.query: no word gets out of its quotation, whatever is in it', () => {
  const hostile = [
    "x' or trashed = true or name contains '",
    "x\\' or trashed = true or name contains \\'",
    'x\\',
    "'",
    "a') or ('sam@home.example' in owners",
  ];
  for (const word of hostile) {
    const q = queryOf(asked({ words: [word] }, 5));
    const fits = readQuery(q);
    assert.ok(fits(file(`before ${word} behind`)), q);
    assert.ok(!fits(file('something else')), q);
    assert.ok(!fits(file(`before ${word} behind`, true)), q);
  }
  assert.equal(quoted(String.raw`a\'b`), String.raw`'a\\\'b'`);
  assert.equal(decodeURIComponent(searched(["o'clock", 'a/b?c#d'])), "o''clock a/b?c#d");
  assert.doesNotMatch(searched(['a/b?c#d']), /[/?#]/);
});

test('files.query_checked: what is no query is refused before anything goes out', () => {
  const bad: CloudQuery[] = [
    { words: [] },
    { words: ['  ', '"'] },
    { words: Array.from({ length: 11 }, () => 'a') },
    { words: ['a'], kinds: ["image/' or trashed = true"] },
    { words: ['a'], from: 'yesterday' },
    { words: ['a'], to: '2026-13-01' },
    { words: ['a'], to: '2026-01-01T10:00' },
  ];
  for (const q of bad) assert.throws(() => asked(q, 5), codeIs('invalid_argument'), JSON.stringify(q));
  const day = asked({ words: ['a'], from: '2026-05-01', to: '2026-05-01' }, 500);
  assert.deepEqual(
    [day.limit, (day.until ?? 0) - (day.from ?? 0)],
    [20, 24 * 60 * 60_000 - 1],
    'the last day belongs to it',
  );
  for (const id of ['', '../x', 'a/b', 'a?alt=media', 'a b', '%2e%2e', '.', 'x'.repeat(201)])
    assert.ok(!isFileId(id), id);
  for (const id of ['1a-B_c', 'F4C4DC33ADFB9CD3!1234', 'F4C4!s0a1b']) assert.ok(isFileId(id), id);
});

test('files.who: only a whole list with the owner alone in it says so', () => {
  const theOwner = { type: 'user', role: 'owner' };
  const mine: JsonObject = { ownedByMe: true, shared: false, permissions: [theOwner] };
  assert.equal(atGoogle(mine), 'only_owner');
  const other = { type: 'user', role: 'reader' };
  const everybody = { type: 'anyone', role: 'reader' };
  const shared: JsonObject[] = [
    { ...mine, shared: true },
    { ...mine, ownedByMe: false },
    { ...mine, driveId: 'd1' },
    { ...mine, permissions: [theOwner, other] },
    { ...mine, permissions: [everybody] },
    { permissions: [everybody] },
  ];
  for (const o of shared) assert.equal(atGoogle(o), 'shared', JSON.stringify(o));
  const missing: JsonObject[] = [{}, { ...mine, permissions: [] }, { ownedByMe: true, shared: false }];
  const odd: JsonObject[] = [
    { ...mine, permissions: 'none' },
    { ...mine, shared: 'false' },
    { ...mine, ownedByMe: 1 },
  ];
  for (const o of [...missing, ...odd]) assert.equal(atGoogle(o), 'unknown', JSON.stringify(o));

  const owner: JsonObject = { roles: ['owner'], grantedToV2: { user: { id: 'u1' } } };
  assert.equal(atMicrosoft({ value: [owner] }), 'only_owner');
  const open: JsonObject[][] = [
    [owner, { roles: ['read'], link: { scope: 'anonymous' } }],
    [{ roles: ['read'], link: { scope: 'anonymous' } }],
    [{ ...owner, link: { scope: 'organization' } }],
    [{ ...owner, invitation: { email: 'x@example.com' } }],
    [{ roles: ['owner'], grantedToV2: { siteGroup: { id: 'g1' } } }],
    [{ roles: ['owner'], grantedToV2: { user: { id: 'u1' }, group: { id: 'g1' } } }],
    [{ roles: ['write'], grantedToV2: { user: { id: 'u1' } } }],
    [{}],
  ];
  for (const value of open) assert.equal(atMicrosoft({ value }), 'shared', JSON.stringify(value));
  const page: JsonObject = { value: [owner], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/more' };
  const none: JsonObject[] = [{}, { value: [] }, { value: 'x' }, page];
  for (const o of none) assert.equal(atMicrosoft(o), 'unknown', JSON.stringify(o));
});

test('files.hosts: bytes are taken from the hosts of Microsoft and from no other', () => {
  const good = ['https://a.files.1drv.com/x', 'https://firm-my.sharepoint.com/x?tempauth=1'];
  for (const url of good) assert.ok(handsOut(new URL(url)), url);
  const host = 'files.1drv.com';
  const bad = [
    ...['http://files.1drv.com/x', 'https://files.1drv.com:8443/x', `https://u:p@${host}/x`],
    ...['https://1drv.com.example.com/x', 'https://evil1drv.com/x', 'https://sharepoint.com/x'],
    ...['https://127.0.0.1/x', 'https://a.example.com/files.1drv.com', 'file:///etc/hosts'],
  ];
  for (const url of bad) assert.ok(!handsOut(new URL(url)), url);
});
