import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Breakers } from '../../src/models/breakers.ts';
import { lastAccount, lapseBilling, rememberAccount } from '../../src/runtime/claude-plan/billing.ts';
import { type PlanLoginParts, PlanLogins } from '../../src/runtime/plan-logins.ts';
import { PlanLeaves } from '../../src/runtime/plan-leaves.ts';
import { settle } from '../support/fake-clock.ts';
import { type TempStore, tempStore } from '../support/temp-store.ts';

const [ONE, TWO] = ['acc_00000000000000000000000001', 'acc_00000000000000000000000002'];
const GONE = { code: 'provider_auth', details: { ownText: true, reason: 'plan_signed_out' } };

/** Signs a leave that ran unattended work on the sign-in `account`. */
const grantLeave = (x: TempStore, account: string): void => {
  new PlanLeaves({ store: () => x.store, clock: x.clock }).grant({ account, work: 'all', turnsPerDay: 10 });
};
/** How a leave of the sign-in ended, if it did. */
const endedBy = (x: TempStore, account: string): unknown =>
  x.store.readTx((r) =>
    r.prepare('SELECT ended_by AS by FROM plan_leaves WHERE account_id = ?').all([account]),
  )[0]?.['by'];
/** The open owner notices that this sign-in's plan work has stopped. */
const stoppedCards = (x: TempStore, account: string): number =>
  x.store.readTx((r) =>
    r
      .prepare(
        "SELECT 1 FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
      )
      .all([`plan_leave_stopped:${account}`]),
  ).length;

interface Lab extends TempStore {
  logins: PlanLogins;
  root: string;
  /** Makes the account, and the folder that the program of the vendor signed in at. */
  signedIn(account: string): void;
  /** As Connections marks a row before it takes it away. */
  leaving(account: string): void;
  /** What the database holds of it, besides its row. */
  kept(account: string): string[];
}
function lab(t: TestContext, o: Partial<PlanLoginParts> = {}): Lab {
  const s = tempStore(t);
  const store = () => s.store;
  const root = join(s.dir.root, 'claude', 'logins');
  const breakers = new Breakers(store, s.clock);
  const logins = new PlanLogins({
    runtime: 'claude',
    ...{ root, store, clock: s.clock, log: () => s.log },
    letGo: (account) => breakers.forget(account),
    ...o,
  });
  const folder = (account: string): void => {
    mkdirSync(join(root, account), { recursive: true });
    writeFileSync(join(root, account, 'login'), 'of the vendor');
  };
  return {
    ...{ ...s, logins, root },
    signedIn: (account) => {
      folder(account);
      s.store.tx((x) => {
        x.prepare(
          `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
           VALUES (?, 'personal', 'provider', 'A plan', 'ok', 0, 1, 1, 1, '{}', 0)`,
        ).run([account]);
        rememberAccount(x, account, { email: 'owner@example.test' }, 1);
        x.prepare(
          "INSERT INTO breakers (provider, state, until, reason, created_at) VALUES (?, ?, ?, '', 0)",
        ).run([`anthropic-plan/${account}`, 'cooling', s.clock.now() + 60_000]);
      });
    },
    leaving: (account) =>
      s.store.tx((x) => x.prepare("UPDATE accounts SET state = 'removing' WHERE id = ?").run([account])),
    kept: (account) =>
      s.store.readTx((r) =>
        [
          ...r.prepare('SELECT key AS k FROM meta WHERE instr(key, ?) > 0').all([account]),
          ...r.prepare('SELECT provider AS k FROM breakers WHERE instr(provider, ?) > 0').all([account]),
        ].map((x) => String(x['k'])),
      ),
  };
}

test('plan_logins.order: what waits, then what runs, then the vendor, and the folder and the rows last', async (t) => {
  const done: string[] = [];
  const say = (what: string) => () => {
    done.push(`${what}${existsSync(x.logins.folder(ONE)) ? '' : ', without a folder'}`);
    return Promise.resolve();
  };
  const x: Lab = lab(t, {
    giveUp: say('what waits'),
    tell: async () => {
      // The program starts once more, for this alone, and is ended when that is over.
      x.logins.begins(ONE, say('its program'), true);
      assert.throws(() => x.logins.begins(ONE, () => Promise.resolve()), GONE);
      await say('the vendor')();
    },
    drop: () => {
      done.push('the rows');
      return true;
    },
  });
  x.signedIn(ONE);
  x.signedIn(TWO);
  const over = x.logins.begins(ONE, async () => {
    over();
    await say('a turn')();
  });
  x.logins.begins(ONE, say('a turn that is over'))();
  x.logins.begins(TWO, () => assert.fail('it is of another sign-in'));
  x.leaving(ONE);
  const [first, second] = [x.logins.signOut(ONE), x.logins.signOut(ONE)];
  await Promise.all([first, second]);
  assert.deepEqual(done, ['what waits', 'a turn', 'the vendor', 'its program', 'the rows']);
  assert.deepEqual([readdirSync(x.root), x.kept(ONE)], [[TWO], []]);
  assert.equal(x.kept(TWO).length, 2, 'the other one stays as it was');
  await x.logins.signOut(ONE);
});

test('plan_logins.begins: nothing begins with a sign-in that is on its way out, and it can begin anew after that', async (t) => {
  const x = lab(t);
  x.signedIn(ONE);
  const hold = Promise.withResolvers<void>();
  x.logins.begins(ONE, () => hold.promise);
  const out = x.logins.signOut(ONE);
  assert.throws(() => x.logins.begins(ONE, () => Promise.resolve()), GONE);
  await settle();
  assert.equal(existsSync(x.logins.folder(ONE)), true, 'the folder stays until the last turn has ended');
  hold.resolve();
  await Promise.all([out, x.logins.settled(ONE)]);
  assert.equal(existsSync(x.logins.folder(ONE)), false);
  x.logins.begins(ONE, () => Promise.resolve());
  x.leaving(ONE);
  assert.throws(() => x.logins.begins(ONE, () => Promise.resolve()), GONE);
  assert.throws(() => x.logins.begins(TWO, () => Promise.resolve()), GONE, 'nobody knows it');
});

test('plan_logins.stuck: what is needed to tell the vendor stays until they were told, or until it is given up', async (t) => {
  const told: string[] = [];
  let isSilent = true;
  const tell = (account: string): Promise<void> => {
    told.push(account);
    return isSilent ? new Promise(() => undefined) : Promise.resolve();
  };
  const x = lab(t, { tell });
  for (const account of [ONE, TWO]) {
    x.signedIn(account);
    const out = assert.rejects(x.logins.signOut(account), { code: 'timeout' });
    await settle();
    await x.clock.advance(15_000);
    await out;
    assert.equal(existsSync(x.logins.folder(account)), true);
    assert.equal(
      x.store.readTx((r) => lastAccount(r, account)),
      null,
      'whose it was is forgotten at once',
    );
  }
  // A daemon that starts anew knows it too.
  const after = new PlanLogins({
    runtime: 'claude',
    ...{ root: x.root, store: () => x.store, clock: x.clock, log: () => x.log, tell },
    letGo: () => undefined,
  });
  for (const logins of [x.logins, after])
    assert.throws(() => logins.begins(ONE, () => Promise.resolve()), GONE);
  isSilent = false;
  await after.signOut(ONE);
  x.leaving(TWO);
  await after.forget(TWO);
  assert.deepEqual(told, [ONE, TWO, ONE], 'whoever gives up asks nobody once more');
  assert.deepEqual([readdirSync(x.root), x.kept(TWO)], [[], []]);
  after.begins(ONE, () => Promise.resolve());
});

test('plan_logins.shutdown: a failed writer blocks sign-out and forced forget until it stops', async (t) => {
  const told: string[] = [];
  const x = lab(t, {
    tell: (account) => {
      told.push(account);
      return Promise.resolve();
    },
  });
  x.signedIn(ONE);
  let stopped = false;
  x.logins.begins(ONE, () => (stopped ? Promise.resolve() : Promise.reject(new Error('still running'))));
  await assert.rejects(x.logins.signOut(ONE), /still running/);
  await assert.rejects(x.logins.forget(ONE), /still running/);
  assert.deepEqual(told, []);
  assert.equal(x.logins.isLeaving(ONE), true);
  assert.throws(() => x.logins.begins(ONE, () => Promise.resolve()), GONE);
  assert.equal(existsSync(join(x.root, ONE, 'login')), true);
  stopped = true;
  await x.logins.signOut(ONE);
  assert.deepEqual(told, [ONE]);
  assert.equal(x.logins.isLeaving(ONE), false);
  assert.deepEqual(readdirSync(x.root), []);
});

test('plan_logins.shutdown: a timeout delays the vendor until the writer finishes', async (t) => {
  let told = false;
  const x = lab(t, {
    tell: () => {
      told = true;
      return Promise.resolve();
    },
  });
  x.signedIn(ONE);
  const stopped = Promise.withResolvers<void>();
  const over = x.logins.begins(ONE, () => stopped.promise);
  const out = assert.rejects(x.logins.signOut(ONE), { code: 'timeout' });
  await x.clock.advance(15_000);
  await out;
  assert.equal(told, false);
  assert.equal(x.logins.isLeaving(ONE), true);
  assert.equal(existsSync(join(x.root, ONE, 'login')), true);
  stopped.resolve();
  over();
  await x.logins.signOut(ONE);
  assert.equal(told, true);
  assert.equal(x.logins.isLeaving(ONE), false);
  assert.deepEqual(readdirSync(x.root), []);
});

test('plan_logins.shutdown: forced forget waits for the farewell writer even when the vendor fails', async (t) => {
  const stopped = Promise.withResolvers<void>();
  const x: Lab = lab(t, {
    tell: (account) => {
      x.logins.begins(account, () => stopped.promise, true);
      return Promise.reject(new Error('vendor unavailable'));
    },
  });
  x.signedIn(ONE);
  const out = assert.rejects(x.logins.forget(ONE), { code: 'timeout' });
  await x.clock.advance(15_000);
  await out;
  assert.equal(x.logins.isLeaving(ONE), true);
  assert.equal(existsSync(join(x.root, ONE, 'login')), true);
  stopped.resolve();
  await x.logins.forget(ONE);
  assert.deepEqual(readdirSync(x.root), []);
  assert.equal(x.logins.isLeaving(ONE), false);
});

test('plan_logins.clear: an interrupted removal resumes outside the helper folder at startup', async (t) => {
  for (const action of ['signOut', 'forget'] as const) {
    const x = lab(t);
    x.signedIn(ONE);
    const folder = x.logins.folder(ONE);
    const rename = fs.rename;
    let staged = '';
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (from === folder) {
        staged = String(to);
        throw new Error('interrupted after rename');
      }
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(x.logins[action](ONE), /interrupted after rename/);
    } finally {
      fs.rename = rename;
      syncBuiltinESMExports();
    }
    assert.equal(existsSync(folder), false);
    assert.equal(dirname(dirname(staged)), x.root);
    assert.equal((await fs.stat(dirname(staged))).mode & 0o777, 0o700);
    assert.equal(existsSync(join(staged, 'login')), true);
    assert.equal(x.logins.isLeaving(ONE), true);
    const after = new PlanLogins({
      runtime: 'claude',
      root: x.root,
      store: () => x.store,
      clock: x.clock,
      log: () => x.log,
      letGo: () => undefined,
    });
    await after.sweep();
    assert.deepEqual(readdirSync(x.root), []);
    assert.equal(after.isLeaving(ONE), false);
  }
});

test('plan_logins.pause: signed out while the account stays, its bill has to be signed for anew, from the first time on', async (t) => {
  const x = lab(t);
  x.signedIn(ONE);
  const pause = () =>
    x.store.readTx((r) =>
      r.prepare('SELECT value FROM meta WHERE key = ?').get([`plan_billing_lapse:${ONE}`]),
    )?.['value'];
  const first = JSON.stringify(x.clock.now());
  await x.logins.signOut(ONE);
  assert.equal(
    x.store.readTx((r) => lastAccount(r, ONE)),
    null,
  );
  assert.equal(pause(), first);
  await x.clock.advance(1_000);
  await x.logins.signOut(ONE);
  assert.equal(pause(), first, 'there was no login any more that could have ended');
});

test('plan_logins.sweep: a folder without its account goes at a start, and every other one stays', async (t) => {
  const told: string[] = [];
  const x = lab(t, {
    known: () => [ONE],
    tell: (account) => {
      told.push(account);
      return Promise.resolve();
    },
  });
  await x.logins.sweep();
  assert.deepEqual(told, [ONE], 'something is kept of it elsewhere');
  told.length = 0;
  const lost = 'acc_00000000000000000000000003';
  for (const account of [ONE, TWO, lost]) x.signedIn(account);
  mkdirSync(join(x.root, '.not ours'));
  // After a way back the row is not there. One that is on its way out is another's to end.
  x.store.tx((q) => {
    q.prepare('DELETE FROM accounts WHERE id = ?').run([lost]);
    lapseBilling(q, lost, 1);
  });
  x.leaving(TWO);
  await x.logins.sweep();
  assert.deepEqual(told, [lost]);
  assert.deepEqual(readdirSync(x.root).sort(), ['.not ours', ONE, TWO]);
  assert.deepEqual(x.kept(lost), []);
  assert.equal(x.kept(ONE).length, 2);
});

test('plan_logins.sweep: a sign-out that a crash or a silent vendor left open goes on at a start', async (t) => {
  const told: string[] = [];
  const taken: string[] = [];
  let isStuck = true;
  const x = lab(t, {
    tell: (account) => {
      told.push(account);
      return isStuck ? Promise.reject(new Error('it does not answer')) : Promise.resolve();
    },
    takeAway: (_, account) => void taken.push(account),
  });
  const lost = 'acc_00000000000000000000000003';
  for (const account of [ONE, TWO, lost]) {
    x.signedIn(account);
    if (account !== TWO) await assert.rejects(x.logins.signOut(account));
  }
  x.store.tx((q) => q.prepare('DELETE FROM accounts WHERE id = ?').run([lost]));
  told.length = 0;
  await x.logins.sweep();
  assert.deepEqual([told.toSorted(), taken], [[ONE, lost], [ONE]], 'one with an account is tried for a day');
  assert.deepEqual(readdirSync(x.root).toSorted(), [ONE, TWO, lost]);

  await x.clock.advance(24 * 60 * 60_000);
  told.length = 0;
  isStuck = false;
  await x.logins.sweep();
  assert.deepEqual(told, [ONE], 'nobody tries for longer than a day');
  assert.deepEqual([readdirSync(x.root), x.kept(ONE).length, x.kept(lost)], [[TWO], 1, []]);
});

test('plan_logins.folder: a name that leads elsewhere is refused', async (t) => {
  const x = lab(t);
  for (const name of ['', '.', '..', '../x', 'a/b', 'a\\b']) {
    assert.throws(() => x.logins.folder(name), { code: 'invalid_argument' });
    await assert.rejects(x.logins.signOut(name), { code: 'invalid_argument' });
  }
});

// R-637 point 10 (desk 2026-12-27): the sign-in going takes the leave that ran unattended work on it. The owner's own
// sign-out in the app is answered on the sheet there, so it ends the leave silently; only the startup sweep — which he is
// not present for — tells him.
test('plan_logins.leave_ends: signing a plan login out takes its leave back, silently', async (t) => {
  const x = lab(t, { tell: () => Promise.resolve() });
  x.signedIn(ONE);
  x.thread();
  grantLeave(x, ONE);
  await x.logins.signOut(ONE);
  assert.equal(endedBy(x, ONE), 'sign_in', 'the removed sign-in ended its leave');
  assert.equal(stoppedCards(x, ONE), 0, 'the owner did it himself, so no notice follows');
});

test('plan_logins.sweep_leave: a login gone while the daemon was off takes its leave back at the start, and tells the owner once', async (t) => {
  const x = lab(t, { tell: () => Promise.resolve() });
  x.signedIn(ONE);
  x.thread();
  grantLeave(x, ONE);
  // The owner removed the sign-in while the daemon was off: its row is gone, its leave is not.
  x.store.tx((q) => q.prepare('DELETE FROM accounts WHERE id = ?').run([ONE]));
  await x.logins.sweep();
  assert.equal(endedBy(x, ONE), 'sign_in', 'the start sweep ended the orphaned leave');
  assert.equal(stoppedCards(x, ONE), 1, 'the owner, not present for the sweep, is told once');
});
