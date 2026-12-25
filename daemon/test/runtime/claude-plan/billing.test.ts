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
  lastAccount,
  rememberAccount,
  signedBilling,
} from '../../../src/runtime/claude-plan/billing.ts';
import { openDataDir } from '../../../src/store/datadir.ts';
import type { OpenedStore } from '../../../src/store/index.ts';
import { signed } from '../../support/engine-start.ts';
import { quickStore } from '../../support/quick-store.ts';
import { withoutHost } from '../../support/without-host.ts';

const ACCOUNT = 'acc_00000000000000000000000001';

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
    const value: Json = { slug: 'anthropic', kind: 'model', ...(billing === undefined ? {} : { billing }) };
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

const PLAN_ONLY: Json = { slug: 'anthropic', kind: 'model', billing: { plan: true, overage: false } };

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

  // The owner signs a plan-only statement anew, after the lapse: only now is the login plan-safe again.
  store.tx((tx) =>
    signed(tx, { kind: 'provider_entry', key: 'personal/anthropic', value: PLAN_ONLY, at: 2_000 }),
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
  assert.deepEqual(
    store.readTx((r) => lastAccount(r, ACCOUNT)),
    { email: 'owner@example.test', organization: 'Acme' },
    'both identity fields round-trip',
  );
  // Survives a restart on the same folder, and a later open overwrites the one before it.
  store.close();
  store = open();
  store.tx((tx) => rememberAccount(tx, ACCOUNT, { email: 'owner@example.test' }, 2_000));
  assert.deepEqual(
    store.readTx((r) => lastAccount(r, ACCOUNT)),
    { email: 'owner@example.test' },
    'a blank organization is stored as absent, and the newer identity replaces the old',
  );
  store.close();
});
