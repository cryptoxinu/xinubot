import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Head } from '../../src/connectors/mail/types.ts';
import { answeredIn, keepPast } from '../../src/ways/past.ts';
import { DAY, waysLab } from './support/lab.ts';

const HOUR = 3_600_000;
const NOW = 400 * DAY;
const OWN = 'owner@example.com';
const named = (value: string) => ({ name: null, handle: { kind: 'email' as const, value } });
let ids = 0;
const mail = (threadId: string, from: string, at: number, o: Partial<Head> = {}): Head => ({
  ...{ id: `m${(ids += 1)}`, threadId, date: at, from: named(from), fromText: '', cc: [], replyTo: [] },
  ...{
    to: [named(from === OWN ? 'ilse@example.com' : OWN)],
    subject: 'secret words',
    snippet: 'secret words',
  },
  ...{
    hasAttachment: false,
    sent: from === OWN,
    draft: false,
    away: false,
    spam: false,
    labels: [],
    automatic: false,
    authenticated: 'pass',
  },
  ...o,
});
const took = (heads: Head[]): [string, number | null][] =>
  answeredIn(heads, [OWN], NOW).map((a) => [a.handle, a.tookMs === null ? null : a.tookMs / HOUR]);

test('ways.past: how long a mail waited, one answer for several in a row, and none for what asked nobody', () => {
  const t0 = NOW - 20 * DAY;
  const ilse = 'ilse@example.com';
  assert.deepEqual(took([mail('a', ilse, t0), mail('a', OWN, t0 + HOUR)]), [[ilse, 1]]);
  assert.deepEqual(took([mail('b', ilse, t0), mail('b', ilse, t0 + HOUR), mail('b', OWN, t0 + 3 * HOUR)]), [
    [ilse, 2],
  ]);
  assert.deepEqual(took([mail('c', ilse, t0)]), [[ilse, null]]);
  assert.deepEqual(took([mail('d', ilse, NOW - DAY)]), [], 'it may still get its answer');
  assert.deepEqual(took([mail('e', ilse, t0, { automatic: true })]), []);
  assert.deepEqual(
    took([mail('f', ilse, t0, { to: [named('all@example.com')] })]),
    [],
    'only in copy or by a list',
  );
  assert.deepEqual(took([mail('g', OWN, t0)]), []);
  assert.deepEqual(
    took([mail('h', ilse, t0), mail('h', OWN, t0 + HOUR, { automatic: true })]),
    [[ilse, null]],
    'a program answered',
  );
});

test('ways.past: kept is who, when and how long, of people in the address book, and once', (t) => {
  const s = waysLab(t);
  s.person('Ilse Brandt', 'ilse@example.com');
  const found = answeredIn(
    [mail('a', 'ilse@example.com', NOW - 9 * DAY), mail('b', 'nobody@example.com', NOW - 9 * DAY)],
    [OWN],
    NOW,
  );
  const keep = (): number =>
    s.store.tx((tx) => {
      const personOf = s.look((_, look) => look.personOf, 'work', tx);
      return keepPast(tx, { space: 'work', accountId: 'acc', found, personOf });
    });
  assert.deepEqual([keep(), keep()], [1, 1]);
  const rows = s.store.readTx((r) => r.prepare('SELECT * FROM way_past').all());
  assert.equal(rows.length, 1);
  assert.doesNotMatch(JSON.stringify(rows), /secret|example/);
});
