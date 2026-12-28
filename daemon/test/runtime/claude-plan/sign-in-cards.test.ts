/**
 * A1 (R-637): a lost plan sign-in raises one card per audience, not one across every thread. A card raised in a talk
 * private to one device is never seen in a shared space, so a shared talk that meets the same lost sign-in must still get
 * its own prompt; two talks of the SAME audience share one card (LN-7). The card body carries only the account and a
 * plain reason, so the shared talk is told nothing of the private one.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openSignInCards, signInCardReaches } from '../../../src/runtime/claude-plan/sign-in-cards.ts';
import { accountId } from '../../support/sign-in.ts';
import { DEVICE, NO_LABELS, type TempStore, tempStore } from '../../support/temp-store.ts';

/** A talk only one device may see (`private_to` set): its own audience. */
const privateThread = (s: TempStore, device: string): string => {
  const id = s.newId('thr');
  s.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
         VALUES (?, 'main', 'personal', 'A private talk', 1, ?, '[]', ?, ?)`,
      )
      .run([id, JSON.stringify(NO_LABELS), device, s.clock.now()]),
  );
  return id;
};
const putSignIn = (s: TempStore, threadId: string, account: string): string =>
  s.store.tx((tx) =>
    tx.putCard({
      ...{ kind: 'sign_in', threadId, createdBy: 'engine', labels: NO_LABELS },
      body: { accountId: account, reason: 'the sign-in is no longer good' },
    }),
  );

test('sign_in_cards.audience: a private talk’s card does not suppress a shared talk’s prompt', (t) => {
  const s = tempStore(t);
  const account = accountId('plan');
  const privateTalk = privateThread(s, DEVICE);
  const shared = s.thread({ space: 'work' });

  putSignIn(s, privateTalk, account);

  assert.equal(
    s.store.readTx((r) => signInCardReaches(r, account, privateTalk)),
    true,
    'the private talk already has the card, so it raises no second one',
  );
  assert.equal(
    s.store.readTx((r) => signInCardReaches(r, account, shared)),
    false,
    'the shared talk never sees the private card, so it still gets its own prompt (A1)',
  );
});

test('sign_in_cards.audience: two talks of the same audience share one card, and another account is its own', (t) => {
  const s = tempStore(t);
  const account = accountId('plan');
  const other = accountId('two');
  const shared = s.thread({ space: 'work' });
  const sameSpace = s.thread({ space: 'work' });

  putSignIn(s, shared, account);

  assert.equal(
    s.store.readTx((r) => signInCardReaches(r, account, sameSpace)),
    true,
    'a second shared talk of the same space sees the card, so no second one goes up (LN-7)',
  );
  assert.equal(
    s.store.readTx((r) => signInCardReaches(r, other, sameSpace)),
    false,
    'another account has no card yet',
  );
  assert.equal(
    s.store.readTx((r) => openSignInCards(r, account)).length,
    1,
    'one card stands for the account so far',
  );
});
