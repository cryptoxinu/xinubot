import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkQuery, wordsOf } from '../../src/web/query-check.ts';
import type { Contact } from '../../src/web/query-check.ts';

const HITS: [string, Contact][] = [
  ['mail sam@example.com about the visa', 'email'],
  ['who is maría.lópez+trip@mail.example.org', 'email'],
  ['ｓａｍ＠example.com', 'email'],
  ['call 415 555 0142', 'phone'],
  ['call 415.555.0142', 'phone'],
  ['call 415-555-0142', 'phone'],
  ['call (415) 555-0142', 'phone'],
  ['call 555-0142', 'phone'],
  ['call +1 415 555 0142', 'phone'],
  ['call +14155550142', 'phone'],
  ['call +1 (415) 555-0112', 'phone'],
  ['call 0044 20 7946 0958', 'phone'],
  ['call 020 7946 0958', 'phone'],
  ['call 06 12 34 56 78', 'phone'],
  ['call 612 345 678', 'phone'],
  ['call +44 7700 900123', 'phone'],
  ['call 415–555–0142', 'phone'],
  ['call ٤١٥ ٥٥٥ ٠١٤٢', 'phone'],
  ['order 12345678', 'digits'],
  ['order 1234\u200b5678', 'digits'],
  ['order 1 2 3 4 5 6 7 8', 'digits'],
  ['card 4000 0000 0000 0002', 'phone'],
];
const PLAIN = [
  'order 1234567',
  'weather 2026-12-24',
  'weather 24.12.2026',
  'events 2025 2026',
  'seasons 2024/25 and 2025/26',
  'node 26.3.1 release notes',
  'chrome 120.0.6099.109',
  'price 1299.00 dollars',
  'price 1,299.00',
  'price 1 299 000 euro',
  'population 8.336.817',
  'flight ab 1234 at 18:45',
  'usb 3.2 gen 2x2',
  'room 12 floor 3',
];

test('query.cut_and_contact: every usual form of a number is taken out, and what is none stays', () => {
  for (const [query, kind] of HITS) {
    const c = checkQuery(query);
    assert.deepEqual(c.contact, [kind], query);
    assert.doesNotMatch(c.sent, /\d{3}|@/, query);
    const open = checkQuery(query, { private: false });
    assert.deepEqual(open.contact, [kind], query);
    assert.match(open.sent, /\d|@/, query);
  }
  for (const query of PLAIN) assert.deepEqual(checkQuery(query), { sent: query, cut: false, contact: [] });
});

test('query.cut_and_contact: 200 signs go, the 201st does not, and nothing alone is no query', () => {
  const words = 'a'.repeat(200);
  assert.deepEqual(checkQuery(words), { sent: words, cut: false, contact: [] });
  assert.deepEqual(checkQuery(`${words}b`), { sent: words, cut: true, contact: [] });
  // What is taken out makes room, and a number across the border is not left in halves.
  assert.equal(checkQuery(`${'a'.repeat(195)} 12345678 end`).sent, `${'a'.repeat(195)} end`);
  assert.equal(checkQuery('sam@example.com').sent, '');
  assert.equal(checkQuery('+1 415 555 0142, sam@example.com!').sent, '');
  assert.equal(checkQuery(`${'a'.repeat(199)}😀`).sent, 'a'.repeat(199));
});

test('ladder.tries: the same words in another order and case are the same question', () => {
  assert.equal(wordsOf('Cheap flights, to LISBON?'), wordsOf('lisbon to flights cheap'));
  assert.notEqual(wordsOf('flights to Lisbon'), wordsOf('flights to Porto'));
});
