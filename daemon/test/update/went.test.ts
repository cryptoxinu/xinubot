import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { type Went, wentSince, wentWords } from '../../src/update/went.ts';
import { tempRoot } from '../support/temp-store.ts';

const ZONE = 'Europe/Vienna';
const at = (day: number): number => Date.UTC(2026, 11, day, 12);
const MAIL = '{"channel":"mail"}';

test('R-542: what went out since the copy is counted, and nothing of whom or what', (t) => {
  const db = openDatabase(join(dirname(tempRoot(t)), 'newer.db'), { waitMs: 0 });
  t.after(() => db.close());
  db.exec(`CREATE TABLE actions (target TEXT, target_key TEXT, state TEXT, dispatched_at INTEGER);
           CREATE TABLE handoffs (state TEXT, at INTEGER)`);
  const action = db.prepare('INSERT INTO actions VALUES (?, ?, ?, ?)');
  const none: Went = { mails: 0, messages: 0, unsure: 0, first: 0, last: 0 };
  action.run([MAIL, 'before', 'confirmed', at(20)]);
  action.run([MAIL, 'never', 'expired', null]);
  action.run([MAIL, 'refused', 'failed', at(24)]);
  // What reaches nobody is no message.
  action.run(['{}', null, 'confirmed', at(24)]);
  assert.deepEqual(wentSince(db, at(22)), none);
  action.run([MAIL, 'a', 'confirmed', at(24)]);
  action.run([MAIL, 'b', 'unconfirmed', at(26)]);
  // A purge took the names, and with them the way.
  action.run(['{"purged":true}', 'c', 'confirmed', at(25)]);
  const handoff = db.prepare('INSERT INTO handoffs VALUES (?, ?)');
  for (const state of ['reported', 'not_sent', 'open']) handoff.run([state, at(23)]);
  assert.deepEqual(wentSince(db, at(22)), {
    ...{ mails: 2, messages: 3, unsure: 2, first: at(23), last: at(26) },
  });
  // A newer build has a state that nobody knows here, and the message may have gone.
  handoff.run(['handed_on', at(23)]);
  assert.equal(wentSince(db, at(22)), null);
  db.exec("DELETE FROM handoffs WHERE state = 'handed_on'");
  action.run([MAIL, 'd', 'sending', null]);
  assert.equal(wentSince(db, at(22)), null);
  db.exec("DELETE FROM actions WHERE state = 'sending'");
  assert.notEqual(wentSince(db, at(22)), null);
  // A newer build keeps them in another way.
  db.exec('ALTER TABLE actions RENAME COLUMN target_key TO place');
  assert.equal(wentSince(db, at(22)), null);
});

test('R-542: the notice says how much went, and without a count that it went', () => {
  const one: Went = { mails: 1, messages: 0, unsure: 0, first: at(24), last: at(24) };
  const LOOK = 'is not shown here any more, so look in what was sent before you send something again.';
  assert.equal(wentWords(one, ZONE), ` After the update 1 mail went out, on 24 December. That ${LOOK}`);
  assert.equal(
    wentWords({ ...one, mails: 3, messages: 1, unsure: 1, last: at(26) }, ZONE),
    ` After the update 3 mails and 1 message went out, between 24 December and 26 December. For 1 of them it is not certain. That ${LOOK}`,
  );
  assert.equal(wentWords({ ...one, mails: 0 }, ZONE), '');
  const alone = ` What your bots sent after the update did go out. It ${LOOK}`;
  for (const unknown of [null, undefined, {} as Went, { ...one, mails: '1' } as unknown as Went])
    assert.equal(wentWords(unknown, ZONE), alone);
});
