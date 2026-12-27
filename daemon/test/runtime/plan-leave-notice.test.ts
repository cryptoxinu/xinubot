/**
 * R-637 points 10 & 14 (as the desk refined them 2026-12-27): a leave is taken back when the vendor refuses the plan,
 * the account is swapped, the sign-in is removed, or the mandate ends. The owner hears of it ONLY for the ends he is not
 * present for — the vendor refusing, and the startup sweep finding a sign-in gone while the daemon was off — and then
 * EXACTLY ONCE per sign-in. The ends he makes himself in the app (signing out, swapping, ending the mandate) are already
 * answered on the sheet there, so they are silent. And if a sign-in card for the account is already open, that card
 * carries the sentence rather than a notice of its own (exception b). The message is written in the same transaction that
 * ends the leave, so it never outlives an end that was rolled back.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlanLeaves } from '../../src/runtime/plan-leaves.ts';
import { NO_LABELS, tempStore } from '../support/temp-store.ts';

type Store = ReturnType<typeof tempStore>;

const leaves = (s: Store): PlanLeaves => new PlanLeaves({ store: () => s.store, clock: s.clock });

/** The open owner notices about a stopped plan leave. */
const stoppedCards = (s: Store): { code: string; text: string }[] =>
  s.store
    .readTx((r) =>
      r
        .prepare(
          "SELECT json_extract(body, '$.code') AS code, json_extract(body, '$.text') AS text FROM cards WHERE kind = 'notice' AND state = 'open'",
        )
        .all([]),
    )
    .map((row) => ({ code: String(row['code']), text: String(row['text']) }));

/** Opens a sign-in card for the account, as the runtime does on a lost login, and gives the thread it sits in. */
const openSignIn = (
  s: Store,
  threadId: string,
  account: string,
  reason = 'the sign-in is no longer good',
): void => {
  s.store.tx((t) =>
    t.putCard({
      kind: 'sign_in',
      threadId,
      createdBy: 'engine',
      labels: NO_LABELS,
      body: { accountId: account, reason },
    }),
  );
};

/** The reason of the open sign-in card for the account, if any. */
const signInReason = (s: Store, account: string): string | null => {
  const row = s.store.readTx((r) =>
    r
      .prepare(
        "SELECT json_extract(body, '$.reason') AS reason FROM cards WHERE kind = 'sign_in' AND state = 'open' AND json_extract(body, '$.accountId') = ?",
      )
      .get([account]),
  );
  return row === undefined ? null : String(row['reason']);
};

const leaveOf = (s: Store, account: string): { by: unknown; ended: boolean } => {
  const [row] = s.store.readTx((r) =>
    r.prepare('SELECT ended_by AS by, ended_at AS at FROM plan_leaves WHERE account_id = ?').all([account]),
  );
  return { by: row?.['by'], ended: row?.['at'] != null };
};

test('plan_leave_notice.vendor: a vendor refusal ends the leave and tells the owner once', (t) => {
  const s = tempStore(t);
  s.thread();
  const pl = leaves(s);
  pl.grant({ account: 'acc_a', work: 'all', turnsPerDay: 10 });
  pl.end('acc_a', 'vendor');
  const cards = stoppedCards(s);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.code, 'plan_leave_stopped:acc_a');
  assert.match(cards[0]?.text ?? '', /stopped.*sign a new leave/i);
  assert.deepEqual(leaveOf(s, 'acc_a'), { by: 'vendor', ended: true });
  // The same cause again finds the leave already ended, so no second card goes up.
  pl.end('acc_a', 'vendor');
  assert.equal(stoppedCards(s).length, 1);
});

test('plan_leave_notice.sweep: a sign-in gone while off ends the leave and tells the owner once', (t) => {
  const s = tempStore(t);
  s.thread();
  const pl = leaves(s);
  pl.grant({ account: 'acc_a', work: 'all', turnsPerDay: 10 });
  // What `plan-logins` #clear does under the startup sweep: end by the sign-in, with a cause, so the owner hears.
  pl.end('acc_a', 'sign_in', undefined, 'sign_in');
  const cards = stoppedCards(s);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.code, 'plan_leave_stopped:acc_a');
  assert.equal(leaveOf(s, 'acc_a').by, 'sign_in');
});

test('plan_leave_notice.swap: a swapped account ends the leave, recorded as the sign-in, but is silent', (t) => {
  const s = tempStore(t);
  s.thread();
  const pl = leaves(s);
  pl.grant({ account: 'acc_a', work: 'all', turnsPerDay: 10 });
  // The runtime's swap path: end by the sign-in with NO cause — the thrown answer tells the owner, so no notice.
  pl.end('acc_a', 'sign_in');
  assert.equal(stoppedCards(s).length, 0);
  assert.deepEqual(leaveOf(s, 'acc_a'), { by: 'sign_in', ended: true });
});

test('plan_leave_notice.owner_sheet: an owner-made end needs no card', (t) => {
  const s = tempStore(t);
  s.thread();
  const pl = leaves(s);
  pl.grant({ account: 'acc_a', work: 'all', turnsPerDay: 10 });
  pl.end('acc_a', 'owner');
  assert.equal(stoppedCards(s).length, 0);
  assert.deepEqual(leaveOf(s, 'acc_a'), { by: 'owner', ended: true });
});

test('plan_leave_notice.none: an end that reaches no live leave tells nobody', (t) => {
  const s = tempStore(t);
  s.thread();
  leaves(s).end('acc_a', 'vendor');
  assert.equal(stoppedCards(s).length, 0);
});

test('plan_leave_notice.mandate: a mandate the owner ends takes its leave but is silent', (t) => {
  const s = tempStore(t);
  s.thread();
  const pl = leaves(s);
  pl.grant({ account: 'acc_a', work: 'all', turnsPerDay: 10, mandateId: 'mnd_1' });
  s.store.tx((tx) => pl.endForMandate(tx, 'mnd_1'));
  assert.equal(stoppedCards(s).length, 0);
  assert.equal(leaveOf(s, 'acc_a').by, 'owner');
});

test('plan_leave_notice.sign_in_card: an open sign-in card carries the sentence, no notice of its own (b)', (t) => {
  const s = tempStore(t);
  const thr = s.thread();
  const acc = 'acc_00000000000000000000000001'; // the card's accountId is pattern-checked, so a real-shaped id
  openSignIn(s, thr, acc);
  const pl = leaves(s);
  pl.grant({ account: acc, work: 'all', turnsPerDay: 10 });
  pl.end(acc, 'vendor');
  // No separate plan_leave_stopped notice: the sign-in card the owner already has carries the sentence instead.
  assert.equal(stoppedCards(s).length, 0);
  assert.match(signInReason(s, acc) ?? '', /stopped too.*sign a new leave/i);
  // A second end on the same account does not append the sentence twice.
  const before = signInReason(s, acc);
  pl.grant({ account: acc, work: 'primary/shop', turnsPerDay: 5 });
  pl.end(acc, 'vendor', 'primary/shop');
  assert.equal(signInReason(s, acc), before);
  assert.equal(stoppedCards(s).length, 0);
});

test('plan_leave_notice.one_per_sign_in: two causes on one sign-in raise one card, not two', (t) => {
  const s = tempStore(t);
  s.thread();
  const pl = leaves(s);
  pl.grant({ account: 'acc_a', work: 'all', turnsPerDay: 10 });
  pl.grant({ account: 'acc_a', work: 'primary/shop', turnsPerDay: 5 });
  pl.end('acc_a', 'vendor', 'all'); // the broad leave, by a vendor refusal
  pl.end('acc_a', 'sign_in', 'primary/shop', 'sign_in'); // the narrow one, as if swept
  assert.equal(stoppedCards(s).length, 1, 'one card for the sign-in, not one per leave');
});
