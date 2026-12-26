import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Breakers } from '../../../src/models/breakers.ts';
import type { PlanDoor } from '../../../src/models/plan-door.ts';
import { lastAccount, lapseBilling, rememberAccount } from '../../../src/runtime/claude-plan/billing.ts';
import { claudeDoor } from '../../../src/runtime/claude-plan/door.ts';
import { planHolds } from '../../../src/runtime/claude-plan/holds.ts';
import type { Installer } from '../../../src/runtime/claude-plan/installer.ts';
import { type TempStore, tempStore } from '../../support/temp-store.ts';

const ACCOUNT = 'acc_00000000000000000000000001';
/** A plan beside a key of the same vendor, which holds the name `anthropic`. */
const KEY = { provider: 'anthropic-plan', profile: ACCOUNT };

interface Lab extends TempStore {
  door: PlanDoor;
  holds: ReturnType<typeof planHolds>;
  folder: string;
  kept(): number;
}
function lab(t: TestContext): Lab {
  const s = tempStore(t);
  const { clock } = s;
  const store = () => s.store;
  const holds = planHolds({ breakers: new Breakers(store, clock), store, clock, runtime: 'claude' });
  s.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'provider', 'Claude', 'ok', 0, 1, 1, 1, ?, 0)`,
      )
      .run([
        ACCOUNT,
        JSON.stringify({ provider: { slug: KEY.provider, kind: 'plan_login', runtime: 'claude' } }),
      ]),
  );
  const folder = join(s.dir.root, 'logins', ACCOUNT);
  const installer = { check: () => Promise.resolve({ ready: true }) } as unknown as Installer;
  const door = claudeDoor({
    ...{ store, holds, installer, clock, provider: () => KEY.provider },
    ...{ isReady: () => true, loginDir: () => folder, models: () => [] },
    step: () => Promise.resolve('run this on the Mac'),
  });
  const kept = (): number =>
    s.store.readTx(
      (r) =>
        r.prepare('SELECT 1 FROM meta WHERE instr(key, ?) > 0').all([ACCOUNT]).length +
        r.prepare('SELECT 1 FROM breakers WHERE instr(provider, ?) > 0').all([ACCOUNT]).length,
    );
  return { ...s, door, holds, folder, kept };
}

test('claude.door: beginning again lets the first question through, after a try that found nobody', async (t) => {
  const x = lab(t);
  x.holds.signInLost(KEY, 'nobody was signed in');
  assert.equal(x.door.signIn(ACCOUNT).step, 'lost');
  await x.door.start(ACCOUNT);
  assert.deepEqual(x.door.signIn(ACCOUNT), { step: 'waiting', command: 'run this on the Mac' });
  assert.equal(x.holds.signInLostSince(KEY), null);
});

test('claude.door: a sign-in that is taken away leaves nothing, also when nobody was seen in it', async (t) => {
  const x = lab(t);
  mkdirSync(x.folder, { recursive: true });
  writeFileSync(join(x.folder, 'login'), 'of the vendor');
  x.holds.limit(KEY, x.clock.now() + 60_000);
  x.store.tx((tx) => {
    lapseBilling(tx, ACCOUNT, 1);
    tx.prepare("UPDATE accounts SET state = 'removing' WHERE id = ?").run([ACCOUNT]);
  });
  assert.equal(x.door.signIn(ACCOUNT).step, 'signed_out');
  await x.door.signOut(ACCOUNT);
  await x.door.signOut(ACCOUNT);
  assert.deepEqual([existsSync(x.folder), x.kept()], [false, 0]);
});

test('claude.door: signing out forgets who it was, and keeps the pause until the bill is signed for anew', async (t) => {
  const x = lab(t);
  x.store.tx((tx) => rememberAccount(tx, ACCOUNT, { email: 'owner@example.test' }, 1));
  const at = x.clock.now();
  await x.door.signOut(ACCOUNT);
  await x.clock.advance(1_000);
  await x.door.signOut(ACCOUNT);
  assert.equal(
    x.store.readTx((r) => lastAccount(r, ACCOUNT)),
    null,
  );
  const [pause] = x.store.readTx((r) =>
    r.prepare('SELECT value FROM meta WHERE key = ?').all([`plan_billing_lapse:${ACCOUNT}`]),
  );
  assert.equal(pause?.['value'], JSON.stringify(at));
});
