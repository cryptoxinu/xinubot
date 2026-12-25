import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import { systemClock } from '../../../src/clock.ts';
import { createLogger } from '../../../src/log.ts';
import { PatternRedactor } from '../../../src/redact/pattern-redactor.ts';
import { signedBilling } from '../../../src/runtime/claude-plan/billing.ts';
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
