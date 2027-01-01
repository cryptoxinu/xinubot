import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Breakers } from '../../../src/models/breakers.ts';
import type { PlanDoor } from '../../../src/models/plan-door.ts';
import { isRefusedInPlan } from '../../../src/models/plan-refusals.ts';
import { digested, lastAccount, rememberAccount } from '../../../src/runtime/claude-plan/billing.ts';
import { claudeDoor, signedInAs } from '../../../src/runtime/claude-plan/door.ts';
import { planHolds } from '../../../src/runtime/claude-plan/holds.ts';
import { programEnv } from '../../../src/runtime/claude-plan/lockdown.ts';
import { ClaudeSignIn } from '../../../src/runtime/claude-plan/sign-in.ts';
import { PlanLogins } from '../../../src/runtime/plan-logins.ts';
import {
  DEAD_CODE,
  GOOD_CODE,
  ODD_CODE,
  OWNER,
  PAGE,
  askedOf,
  claudeProgram,
  envOf,
} from '../../support/claude-program.ts';
import { until } from '../../support/engine-start.ts';
import { onEnd } from '../../support/on-end.ts';
import { type TempStore, tempStore } from '../../support/temp-store.ts';

const ID = 'acc_00000000000000000000000001';
const WAITS = { step: 'waiting', verificationUrl: PAGE, takesCode: true };
const SIGNED = { step: 'signed_in', email: 'o…@example.test' };

interface Lab extends TempStore {
  /** Whether the program is in place, and how often it was put there. */
  program: { isThere: boolean; fetched: number };
  door: PlanDoor;
  signIn: ClaudeSignIn;
  root: string;
  holds: ReturnType<typeof planHolds>;
  /** When what was signed of its bill last stopped to count. */
  lapsed(): unknown;
}
/** The door of the plan with everything of it real but the program of the vendor, and an account behind it. */
function lab(t: TestContext): Lab {
  const s = tempStore(t);
  const store = () => s.store;
  const root = join(s.dir.root, 'logins');
  mkdirSync(root, { recursive: true });
  const holds = planHolds({
    breakers: new Breakers(store, s.clock),
    store,
    clock: s.clock,
    runtime: 'claude',
  });
  const provider = (): string => 'anthropic';
  const file = claudeProgram(dirname(s.dir.root));
  const state = { isThere: true, fetched: 0 };
  const program = (): Promise<string> => {
    if (!state.isThere) state.fetched += 1;
    state.isThere = true;
    return Promise.resolve(file);
  };
  const logins = new PlanLogins({
    runtime: 'claude',
    ...{ root, store, clock: s.clock, log: () => s.log, letGo: (id: string) => holds.forget(id) },
    giveUp: (id) => signIn.cancel(id),
    tell: (id) => signIn.signOut(id),
  });
  const baseEnv = { ...process.env, SOME_SECRET: 'of the daemon' };
  const signIn: ClaudeSignIn = new ClaudeSignIn({
    ...{ logins, clock: s.clock, log: () => s.log, program },
    installed: () => Promise.resolve(state.isThere ? file : null),
    env: (folder) => programEnv(baseEnv, folder),
    signedIn: (id, who) => signedInAs({ store, provider, holds, clock: s.clock }, id, who),
  });
  onEnd(t, () => signIn.stop());
  s.store.tx((x) =>
    x
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'provider', 'A plan', 'ok', 0, 1, 1, 1, '{}', 0)`,
      )
      .run([ID]),
  );
  const installer = { step: () => ({ step: 'ready' as const }), start: () => undefined };
  return {
    ...{ ...s, root, signIn, holds, program: state },
    door: claudeDoor({ ...{ store, provider, holds, installer, signIn, logins }, isReady: () => true }),
    lapsed: () =>
      s.store.readTx((r) =>
        r.prepare('SELECT value FROM meta WHERE key = ?').get([`plan_billing_lapse:${ID}`]),
      ),
  };
}
const code = (x: Lab, text: string): Promise<void> => x.door.code?.(ID, text) ?? assert.fail('no code');

test('claude_sign_in.whole: the page is handed on, the code goes to the program, and nothing of it is kept', async (t) => {
  const x = lab(t);
  assert.deepEqual(x.door.signIn(ID), { step: 'signed_out' });
  await x.door.start(ID);
  assert.deepEqual(x.door.signIn(ID), WAITS);
  await x.door.start(ID);
  assert.equal(askedOf(x.root).filter((l) => l.startsWith('auth login')).length, 1, 'one that waits goes on');

  await assert.rejects(code(x, 'half-a-code'), { code: 'invalid_argument' });
  await assert.rejects(code(x, `${GOOD_CODE}\nmore`), { code: 'invalid_argument' });
  assert.deepEqual(x.door.signIn(ID), WAITS);
  await code(x, ODD_CODE);
  assert.deepEqual(x.door.signIn(ID), { ...WAITS, isRefused: true });
  await code(x, ` ${GOOD_CODE}\n`);
  assert.deepEqual(x.door.signIn(ID), SIGNED);
  assert.deepEqual(
    x.store.readTx((r) => lastAccount(r, ID)),
    x.store.readTx((r) => ({ ...digested(r, { email: OWNER }), shown: 'o…@example.test' })),
  );
  assert.equal(x.lapsed(), undefined, 'nobody was there before, so nothing that was signed has ended');
  const kept = x.everything();
  for (const secret of [GOOD_CODE, ODD_CODE, 'state=of-the-test']) assert.equal(kept.includes(secret), false);

  // What it signed in with is what a talk finds later, and no secret of the daemon is in it.
  const env = envOf(x.root);
  assert.ok(env.includes(`CLAUDE_CONFIG_DIR=${join(x.root, ID)}`));
  assert.equal(env.join('\n').includes('SOME_SECRET'), false);
  await x.door.signOut(ID);
  assert.equal(askedOf(x.root).at(-1), `auth logout ${ID}`, 'the vendor is told');
  assert.equal(existsSync(join(x.root, ID)), false);
  assert.deepEqual(x.door.signIn(ID), { step: 'signed_out' });
});

test('claude_sign_in.ends: a code that is spent, a page of somebody else and a quarter of an hour end it, and it begins anew', async (t) => {
  const x = lab(t);
  await x.door.start(ID);
  await code(x, DEAD_CODE);
  assert.deepEqual(x.door.signIn(ID), { step: 'failed', reason: 'Claude let nobody in on a plan' });
  await assert.rejects(code(x, GOOD_CODE), { code: 'conflict' });

  const host = 'claude.ai';
  for (const page of [`https://${host}.example/x`, `https://me@${host}/x`, `https://${host}:8443/x`]) {
    writeFileSync(join(x.root, 'page.txt'), page);
    await x.door.start(ID);
    const now = x.door.signIn(ID);
    assert.deepEqual(now, { step: 'failed', reason: "its program named a page that is not Claude's" }, page);
  }
  writeFileSync(join(x.root, 'page.txt'), PAGE);
  await x.door.start(ID);
  await x.clock.advance(15 * 60_000 - 1);
  assert.deepEqual(x.door.signIn(ID), WAITS);
  await x.clock.advance(1);
  await until('it is over', () => x.door.signIn(ID).step === 'failed');
  assert.deepEqual(x.door.signIn(ID), {
    step: 'failed',
    reason: 'nobody signed in at the page within 15 minutes',
  });

  await x.door.start(ID);
  await x.door.cancel(ID);
  assert.deepEqual(x.door.signIn(ID), { step: 'signed_out' }, 'given up');
  await x.door.start(ID);
  await x.door.signOut(ID);
  assert.deepEqual(x.door.signIn(ID), { step: 'signed_out' });
  assert.equal(existsSync(join(x.root, ID)), false, 'taken away while it waited');
});

test('claude_sign_in.there: whoever is signed in already sees no page, and a lost sign-in or a restore is over then', async (t) => {
  const x = lab(t);
  // The daemon ended between the yes of the company and its own note.
  mkdirSync(join(x.root, ID));
  writeFileSync(join(x.root, ID, 'who'), OWNER);
  await x.door.start(ID);
  assert.deepEqual(x.door.signIn(ID), SIGNED);
  assert.deepEqual(askedOf(x.root), [`auth status ${ID}`]);

  const key = { provider: 'anthropic', profile: ID };
  x.holds.signInLost(key, 'the vendor said no');
  assert.deepEqual(x.door.signIn(ID), { step: 'lost', since: x.clock.now() });
  await x.door.start(ID);
  assert.deepEqual(x.door.signIn(ID), SIGNED);

  // A restore marks the row of every account.
  x.store.tx((r) => r.prepare("UPDATE accounts SET state = 'needs_sign_in'").run([]));
  assert.deepEqual(x.door.signIn(ID), { step: 'signed_out' });
  await x.door.start(ID);
  assert.deepEqual(x.door.signIn(ID), SIGNED);
  const [row] = x.raw((db) => db.prepare('SELECT state FROM accounts').all());
  assert.equal(row?.['state'], 'ok');
});

test('claude_sign_in.other: when somebody else signs in, what was signed of the bill has to be signed anew', async (t) => {
  const x = lab(t);
  x.store.tx((r) => rememberAccount(r, ID, { email: 'other@example.test', organization: 'Acme' }, 0));
  await x.door.start(ID);
  await code(x, GOOD_CODE);
  assert.notEqual(x.lapsed(), undefined);
  assert.deepEqual(
    x.store.readTx((r) => lastAccount(r, ID)),
    x.store.readTx((r) => ({ ...digested(r, { email: OWNER }), shown: 'o…@example.test' })),
  );

  // Whoever came in at the page and is not named can be anybody.
  const y = lab(t);
  y.store.tx((r) => rememberAccount(r, ID, { email: 'other@example.test', organization: 'Acme' }, 0));
  writeFileSync(join(y.root, 'nameless.txt'), '');
  await y.door.start(ID);
  await code(y, GOOD_CODE);
  assert.notEqual(y.lapsed(), undefined);
  assert.deepEqual(y.door.signIn(ID), { step: 'signed_in' }, 'no address of somebody else is shown');

  // One who was there all the time is who they were.
  const z = lab(t);
  z.store.tx((r) => rememberAccount(r, ID, { email: OWNER }, 0));
  writeFileSync(join(z.root, 'nameless.txt'), '');
  mkdirSync(join(z.root, ID));
  writeFileSync(join(z.root, ID, 'who'), OWNER);
  await z.door.start(ID);
  assert.deepEqual([z.lapsed(), z.door.signIn(ID)], [undefined, SIGNED]);
});

test('claude_sign_in.holds: a bill that is no longer the plan alone is no limit, and a refused model goes with the login', async (t) => {
  const x = lab(t);
  const key = { provider: 'anthropic', profile: ID };
  x.holds.billingLapsed(key);
  assert.notEqual(x.lapsed(), undefined);
  assert.equal(x.holds.limitedUntil(key), null, 'no time brings it back, only a new signature');
  x.holds.limit(key, x.clock.now() + 60_000);
  assert.equal(x.holds.limitedUntil(key), x.clock.now() + 60_000);

  const isRefused = (): boolean =>
    x.store.readTx((r) => isRefusedInPlan(r, { profile: ID, model: 'big', now: x.clock.now() }));
  x.holds.modelRefused(ID, 'big');
  assert.equal(isRefused(), true);
  await x.door.start(ID);
  await code(x, GOOD_CODE);
  assert.equal(isRefused(), false, 'whoever signs in can have another plan');
  x.holds.modelRefused(ID, 'big');
  await x.door.signOut(ID);
  assert.equal(isRefused(), false);
});

test('claude_sign_in.out: a sign-out counts once its program has said so, and until then nothing uses it', async (t) => {
  const x = lab(t);
  await x.door.start(ID);
  await code(x, GOOD_CODE);
  writeFileSync(join(x.root, 'stuck.txt'), '');
  await assert.rejects(x.door.signOut(ID), { code: 'tool_failed' });
  assert.equal(existsSync(join(x.root, ID)), true, 'without the folder nobody could end it any more');
  assert.deepEqual(x.door.signIn(ID), { step: 'signed_out', isLeaving: true });
  assert.notEqual(x.lapsed(), undefined, 'what was signed of its bill has ended with the word of the owner');
  const asked = askedOf(x.root).length;
  await x.door.start(ID);
  assert.deepEqual(
    [askedOf(x.root).length, x.door.signIn(ID)],
    [asked, { step: 'signed_out', isLeaving: true }],
    'the login that is left lets nobody in again',
  );

  rmSync(join(x.root, 'stuck.txt'));
  x.program.isThere = false;
  await x.door.signOut(ID);
  assert.deepEqual(askedOf(x.root).slice(asked), [`auth logout ${ID}`], 'it is asked a second time');
  assert.equal(x.program.fetched, 1, 'a program that is missing is put in place for it');
  assert.deepEqual([existsSync(join(x.root, ID)), x.door.signIn(ID)], [false, { step: 'signed_out' }]);
  await x.door.signOut(ID);
  assert.equal(askedOf(x.root).length, asked + 1, 'there is nothing left to end');
  await x.door.start(ID);
  assert.deepEqual(x.door.signIn(ID), WAITS, 'and the next one can sign in');
});

test('claude.restore_grant: with no login files only the same owner keeps the grant', async (t) => {
  for (const email of ['other@example.test', 'owner@example.test']) {
    const x = lab(t);
    x.store.tx((t) => rememberAccount(t, ID, { email }, 0));
    const leaves = new PlanLeaves({ store: () => x.store, clock: x.clock, isHosted: () => false });
    leaves.grant({ account: ID, work: 'all', turnsPerDay: 20 });
    x.store.tx((tx) => tx.prepare("UPDATE accounts SET state='needs_sign_in'").run([]));
    await x.door.start(ID);
    await code(x, GOOD_CODE);
    const live = x.store.readTx((r) => r.prepare('SELECT id FROM plan_leaves WHERE ended_at IS NULL').all());
    assert.equal(live.length, email === 'owner@example.test' ? 1 : 0, email);
  }
});
