import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import { systemClock } from '../../../src/clock.ts';
import { createLogger } from '../../../src/log.ts';
import { PatternRedactor } from '../../../src/redact/pattern-redactor.ts';
import {
  lapseBilling,
  isOtherAccount,
  lastAccount,
  rememberAccount,
  signedBilling,
} from '../../../src/runtime/claude-plan/billing.ts';
import { type Did, noteRestored } from '../../../src/restore/restored.ts';
import { openDataDir } from '../../../src/store/datadir.ts';
import type { OpenedStore } from '../../../src/store/index.ts';
import { signed } from '../../support/engine-start.ts';
import { quickStore } from '../../support/quick-store.ts';
import { withoutHost } from '../../../src/policy/host-view.ts';

const ACCOUNT = 'acc_00000000000000000000000001';

/** A billing statement as the owner signs it: it names the account it is about, so one login's statement cannot free
 * another (LN-34). The tests pass the plan/overage words; `storeWith` names the account. */
const naming = (billing: Json | undefined, account: string): Json | undefined =>
  billing === undefined || typeof billing !== 'object' || Array.isArray(billing)
    ? billing
    : { ...billing, account };

/** A store with one Anthropic provider account, and an optional signed `billing` statement on its Personal entry. */
function storeWith(t: TestContext, billing: Json | undefined): OpenedStore {
  const root = mkdtempSync(join(tmpdir(), 'xinu-billing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
  const store = quickStore({ dir: openDataDir(root), clock: systemClock, redactor, log });
  t.after(() => store.close());
  store.tx((tx) => {
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'provider', 'Claude', 'ok', 0, 1, 1, 1, ?, 0)`,
    ).run([ACCOUNT, JSON.stringify({ provider: { slug: 'anthropic' } })]);
    const named = naming(billing, ACCOUNT);
    const value: Json = {
      slug: 'anthropic',
      kind: 'model',
      ...(named === undefined ? {} : { billing: named }),
    };
    signed(tx, { kind: 'provider_entry', key: 'personal/anthropic', value, at: 0 });
  });
  // This is a unit test with no Xinu Host, so each signed rule counts by its signature alone (post-merge trust model).
  return withoutHost(store);
}

test('billing.plan_overage_off: a statement that bills the plan with overage off is plan-safe', (t) => {
  const store = storeWith(t, { plan: true, overage: false });
  assert.deepEqual(signedBilling(() => store)(ACCOUNT), { planOnly: true, overageEnabled: false });
});

test('billing.silent_overage: a statement that bills the plan but is silent on overage is NOT plan-safe', (t) => {
  // The owner must say paid use is off in words; silence is not proof, so the lane falls to the next model (LN-4).
  const store = storeWith(t, { plan: true });
  assert.deepEqual(signedBilling(() => store)(ACCOUNT), { planOnly: false, overageEnabled: false });
});

test('billing.overage_on: a statement with paid overage on is refused and marked overage-enabled', (t) => {
  const store = storeWith(t, { plan: true, overage: true });
  assert.deepEqual(signedBilling(() => store)(ACCOUNT), { planOnly: false, overageEnabled: true });
});

test('billing.unsigned: no billing statement at all is unproven, so not plan-safe', (t) => {
  const store = storeWith(t, undefined);
  assert.deepEqual(signedBilling(() => store)(ACCOUNT), { planOnly: false, overageEnabled: false });
});

const B = 'acc_00000000000000000000000002';

/** A store holding several provider accounts and the signed provider entries named, for the two-login cases (LN-34). */
function twoLogins(
  t: TestContext,
  accounts: { id: string; space: string }[],
  entries: { key: string; billing: Json }[],
): OpenedStore {
  const root = mkdtempSync(join(tmpdir(), 'xinu-billing-two-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
  const store = quickStore({ dir: openDataDir(root), clock: systemClock, redactor, log });
  t.after(() => store.close());
  store.tx((tx) => {
    for (const a of accounts)
      tx.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, ?, 'provider', 'Claude', 'ok', 0, 1, 1, 1, ?, 0)`,
      ).run([a.id, a.space, JSON.stringify({ provider: { slug: 'anthropic' } })]);
    for (const e of entries)
      signed(tx, {
        kind: 'provider_entry',
        key: e.key,
        value: { slug: 'anthropic', kind: 'model', billing: e.billing },
        at: 0,
      });
  });
  return withoutHost(store);
}

// LN-34: one signed statement must not cover every login of that vendor. A plan-only statement signed for the Personal
// login must NOT make a second login in Work look plan-safe — else a login the owner never cleared could cost money.
test('billing.cross_space: a plan-only statement in one space does not free a login in another (LN-34)', (t) => {
  const store = twoLogins(
    t,
    [
      { id: ACCOUNT, space: 'personal' },
      { id: B, space: 'work' },
    ],
    [{ key: 'personal/anthropic', billing: { plan: true, overage: false, account: ACCOUNT } }],
  );
  assert.equal(signedBilling(() => store)(ACCOUNT).planOnly, true, 'the named Personal login is plan-safe');
  assert.deepEqual(
    signedBilling(() => store)(B),
    { planOnly: false, overageEnabled: false },
    'the unsigned Work login is NOT plan-safe, even though the vendor matches',
  );
});

// The door of the sign-ins sets every row up in one space, and the owner may allow it for another alone.
test('billing.other_space: a statement that names the login counts in whichever space it was signed', (t) => {
  const plan = { plan: true, overage: false, account: ACCOUNT };
  const row = [{ id: ACCOUNT, space: 'personal' }];
  const store = twoLogins(t, row, [{ key: 'work/anthropic', billing: plan }]);
  const read = (): unknown => signedBilling(() => store)(ACCOUNT);
  assert.deepEqual(read(), { planOnly: true, overageEnabled: false });
  store.tx((tx) => lapseBilling(tx, ACCOUNT, 100));
  assert.deepEqual(read(), { planOnly: false, overageEnabled: false });
  const again = { kind: 'provider_entry', key: 'work/anthropic', at: 200 } as const;
  store.tx((tx) =>
    signed(tx, { ...again, value: { slug: 'anthropic', kind: 'model', billing: { ...plan, at: 200 } } }),
  );
  assert.deepEqual(read(), { planOnly: true, overageEnabled: false }, 'and so does one signed after a lapse');

  // What one space says of paid use holds for the login, and so everywhere.
  const on = { ...plan, overage: true };
  const both = twoLogins(t, row, [
    { key: 'personal/anthropic', billing: plan },
    { key: 'work/anthropic', billing: on },
  ]);
  assert.deepEqual(signedBilling(() => both)(ACCOUNT), { planOnly: false, overageEnabled: true });
});

// LN-34: two logins of the vendor can stand in one space. The signed statement names the account it is about, so a
// statement for one login does not free the other that shares the space-and-provider key.
test('billing.same_space_named: a statement naming one login does not free the other in the same space (LN-34)', (t) => {
  const store = twoLogins(
    t,
    [
      { id: ACCOUNT, space: 'personal' },
      { id: B, space: 'personal' },
    ],
    [{ key: 'personal/anthropic', billing: { plan: true, overage: false, account: ACCOUNT } }],
  );
  assert.equal(signedBilling(() => store)(ACCOUNT).planOnly, true, 'the named login is plan-safe');
  assert.equal(
    signedBilling(() => store)(B).planOnly,
    false,
    'the other login in the same space is NOT freed by a statement that names only the first',
  );
});

const PLAN_ONLY: Json = {
  slug: 'anthropic',
  kind: 'model',
  billing: { plan: true, overage: false, account: ACCOUNT },
};

// LN-23: a frame that reports paid use lapses the plan-only billing; the pause must stand until the owner signs a
// plan-only statement ANEW. No timer ends it, and an unchanged old statement does not quietly let the plan run again.
// It is kept in `meta`, so it survives a restart on the same data folder.
test('billing.lapse_sticky: a lapse stands until a newer plan-only statement is signed, and survives a restart (LN-23)', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xinu-billing-lapse-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
  const open = (): OpenedStore => {
    const s = quickStore({ dir: openDataDir(root), clock: systemClock, redactor, log });
    return withoutHost(s);
  };

  let store = open();
  store.tx((tx) => {
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'provider', 'Claude', 'ok', 0, 1, 1, 1, ?, 0)`,
    ).run([ACCOUNT, JSON.stringify({ provider: { slug: 'anthropic' } })]);
    signed(tx, { kind: 'provider_entry', key: 'personal/anthropic', value: PLAN_ONLY, at: 100 });
  });
  const read = (): { planOnly: boolean; overageEnabled: boolean } => signedBilling(() => store)(ACCOUNT);
  assert.equal(read().planOnly, true, 'a plan-only statement is plan-safe to start');

  // Paid use lapses it, at a time after the statement was signed.
  store.tx((tx) => lapseBilling(tx, ACCOUNT, 1_000));
  assert.equal(read().planOnly, false, 'after the lapse, the login is not plan-safe');
  // No timer clears it: read again, with nothing re-signed, and it is still not plan-safe.
  assert.equal(read().planOnly, false, 'the pause does not end by itself');

  // It survives a restart: reopen the store on the same folder; the lapse is still in force.
  store.close();
  store = open();
  assert.equal(read().planOnly, false, 'the pause survives a restart');

  // The owner signs a plan-only statement anew, after the lapse: only now is the login plan-safe again. A real new
  // answer stamps its own billing time (`billing.at`), and only that time, not the entry signing time, is read as a
  // fresh answer now (LN-41, point a), so the re-signed value carries it as the writer does.
  store.tx((tx) =>
    signed(tx, {
      kind: 'provider_entry',
      key: 'personal/anthropic',
      value: {
        slug: 'anthropic',
        kind: 'model',
        billing: { plan: true, overage: false, account: ACCOUNT, at: 2_000 },
      },
      at: 2_000,
    }),
  );
  assert.deepEqual(
    read(),
    { planOnly: true, overageEnabled: false },
    'a statement signed after the lapse clears it',
  );
  store.close();
});

// LN-4 (rest): the last signed-in identity is kept in `meta` so a login swap is caught across runs, not only within one
// runtime. The round-trip keeps the two identity fields and survives a restart; a blank field is stored as absent.
test('billing.account_memory: the last signed-in identity round-trips through meta and survives a restart (LN-4)', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xinu-billing-account-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
  const open = (): OpenedStore => quickStore({ dir: openDataDir(root), clock: systemClock, redactor, log });

  let store = open();
  assert.equal(
    store.readTx((r) => lastAccount(r, ACCOUNT)),
    null,
    'nothing is remembered to start',
  );
  store.tx((tx) =>
    rememberAccount(tx, ACCOUNT, { email: 'owner@example.test', organization: 'Acme' }, 1_000),
  );
  const isOther = (email: string, organization?: string): boolean =>
    store.readTx((r) =>
      isOtherAccount(r, ACCOUNT, { email, ...(organization === undefined ? {} : { organization }) }),
    );
  assert.equal(isOther('owner@example.test', 'Acme'), false);
  assert.deepEqual(
    [isOther('owner@example.test', 'Other'), isOther('else@example.test', 'Acme')],
    [true, true],
  );
  // Nothing but a comparison needs them, so neither stands in the database, and with it in a backup (OWN-9).
  const kept = store.readTx((r) => JSON.stringify(r.prepare('SELECT value FROM meta').all()));
  assert.deepEqual([kept.includes('owner@example.test'), kept.includes('Acme')], [false, false]);
  assert.equal(store.readTx((r) => lastAccount(r, ACCOUNT))?.shown, 'o…@example.test');
  // Survives a restart on the same folder, and a later open overwrites the one before it.
  store.close();
  store = open();
  store.tx((tx) => rememberAccount(tx, ACCOUNT, { email: 'owner@example.test' }, 2_000));
  assert.deepEqual(
    [isOther('owner@example.test', 'Any'), isOther('else@example.test')],
    [false, true],
    'a blank organization is stored as absent, and the newer identity replaces the old',
  );
  store.close();
});

/**
 * A store whose Personal Anthropic entry is signed at time `since`, carrying a `billing` statement, with an optional
 * paid-use lapse recorded at `lapse`. Lets a test set the entry's signing time and the statement's own `billing.at`
 * independently, to prove that re-signing the entry (a model choice) does not count as answering the plan question
 * anew (LN-39).
 */
function storeAt(
  t: TestContext,
  o: {
    billing: Json;
    since: number;
    lapse?: number;
    restore?: { at: number; kind?: 'restore' | 'rollback' };
  },
): OpenedStore {
  const root = mkdtempSync(join(tmpdir(), 'xinu-billing-ln39-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
  const store = quickStore({ dir: openDataDir(root), clock: systemClock, redactor, log });
  t.after(() => store.close());
  store.tx((tx) => {
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'provider', 'Claude', 'ok', 0, 1, 1, 1, ?, 0)`,
    ).run([ACCOUNT, JSON.stringify({ provider: { slug: 'anthropic' } })]);
    const named = naming(o.billing, ACCOUNT);
    const value: Json = {
      slug: 'anthropic',
      kind: 'model',
      ...(named === undefined ? {} : { billing: named }),
    };
    signed(tx, { kind: 'provider_entry', key: 'personal/anthropic', value, at: o.since });
    if (o.lapse !== undefined) lapseBilling(tx, ACCOUNT, o.lapse);
    // Record the restore/way-back with the SAME writer the restore transaction uses (`noteRestored`), so the test
    // leans on the real `restored_from` note the reader reads, not a hand-made row (L86).
    if (o.restore !== undefined)
      noteRestored(
        tx,
        {
          ...{ kind: o.restore.kind ?? 'rollback', set: 'a-set', startedAt: o.restore.at, at: o.restore.at },
          ...{ epoch: 2, setAt: 0, auditN: 0, lost: [], lostBefore: [] },
        },
        NO_DID,
      );
  });
  return withoutHost(store);
}

/** A restore's tally is not what these tests read; only its time is, through `restored_from`. */
const NO_DID: Did = {
  expired: 0,
  unconfirmed: [],
  devicesRevoked: 0,
  draftsExpired: 0,
  grantsSuspended: [],
  automationsHeld: 0,
  accountsToSignIn: [],
};

// LN-39 (fifth look): choosing a model re-signs the whole provider entry (a newer signing time) but copies the old
// `billing` object, so `billing.at` is unchanged. Comparing `at`, not the entry's signing time, means a model choice is
// never read as a fresh yes to the plan, so a paid-use pause it should not touch stays in force and the plan does not
// quietly spend real dollars.
test('billing.ln39: a model choice re-signs the entry but does not lift a paid-use pause', (t) => {
  // Answered the plan question at 10, paid use lapsed at 20, then a model choice re-signed the entry at 30.
  const store = storeAt(t, { billing: { plan: true, overage: false, at: 10 }, since: 30, lapse: 20 });
  assert.deepEqual(
    signedBilling(() => store)(ACCOUNT),
    { planOnly: false, overageEnabled: false },
    'the pause stands: the plan question was last answered before the lapse',
  );
});

test('billing.ln39: answering the plan question anew after the lapse lifts the pause', (t) => {
  // The owner answered the plan question again at 40, after the lapse at 20: that, and only that, lifts it.
  const store = storeAt(t, { billing: { plan: true, overage: false, at: 40 }, since: 40, lapse: 20 });
  assert.deepEqual(
    signedBilling(() => store)(ACCOUNT),
    { planOnly: true, overageEnabled: false },
    'answering anew after the lapse brings the plan back',
  );
});

// LN-41 (sixth look, point a): a statement with no `billing.at` of its own is refused, not fallen back to the entry's
// signing time. Without its own `at`, a model choice that re-signed the entry (a newer signing time) and copied the old
// billing object cannot be told from a real new yes, so after a lapse or a restore such a statement would lift the pause
// by accident and let the plan spend real dollars. Our own writer always sets `at`; only crafted text omits it. RED
// before the fix: it fell back to the signing time (re-signed at 30, after the lapse at 20) and read as plan-safe.
test('billing.ln41: a statement with no at does not count as a fresh answer, so it cannot lift a pause', (t) => {
  const store = storeAt(t, { billing: { plan: true, overage: false }, since: 30, lapse: 20 });
  assert.deepEqual(
    signedBilling(() => store)(ACCOUNT),
    { planOnly: false, overageEnabled: false },
    'with no at of its own, the statement is refused and the paid-use pause stands',
  );
});

// L86 (beside LN-39): a way-back (rollback) or a restore brings an older database into force. Its plan-only statement,
// and any "paid use ended" note, are as old as the state restored, so a newer lapse is forgotten. If the reader still
// read the old plan-only yes, one message could spend real dollars. After a restore no plan sign-in counts as plan-only
// until the owner answers the plan question ANEW, strictly after the restore.
test('billing.l86: a way-back to a plan-only statement is NOT plan-safe until the plan is answered anew', (t) => {
  // The owner answered the plan question at 100; a way-back to that older state happened at 200. No fresh answer since.
  const store = storeAt(t, {
    billing: { plan: true, overage: false, at: 100 },
    since: 100,
    restore: { at: 200, kind: 'rollback' },
  });
  assert.deepEqual(
    signedBilling(() => store)(ACCOUNT),
    { planOnly: false, overageEnabled: false },
    'the restored plan-only yes predates the way-back, so the plan may not run on it',
  );
});

test('billing.l86: answering the plan question anew after a restore brings the plan back', (t) => {
  // A full restore at 200; then the owner answered the plan question again at 300. Only that lifts it.
  const store = storeAt(t, {
    billing: { plan: true, overage: false, at: 300 },
    since: 300,
    restore: { at: 200, kind: 'restore' },
  });
  assert.deepEqual(
    signedBilling(() => store)(ACCOUNT),
    { planOnly: true, overageEnabled: false },
    'a plan-only answer signed after the restore is plan-safe again',
  );
});

test('billing.l86: the later of a lapse and a restore governs', (t) => {
  // Answered at 100, paid use lapsed at 150, a fresh answer at 250 would have lifted the lapse — but a way-back at 300
  // (after that answer) brought the older state back, so the plan-only yes must be given again after 300.
  const store = storeAt(t, {
    billing: { plan: true, overage: false, at: 250 },
    since: 250,
    lapse: 150,
    restore: { at: 300, kind: 'rollback' },
  });
  assert.deepEqual(
    signedBilling(() => store)(ACCOUNT),
    { planOnly: false, overageEnabled: false },
    'the way-back is the later bar; the answer at 250 is older than it',
  );
});
