import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Breakers } from '../../src/models/breakers.ts';
import { lastAccount, lapseBilling, rememberAccount } from '../../src/runtime/claude-plan/billing.ts';
import { type PlanLoginParts, PlanLogins } from '../../src/runtime/plan-logins.ts';
import { settle } from '../support/fake-clock.ts';
import { type TempStore, tempStore } from '../support/temp-store.ts';

const [ONE, TWO] = ['acc_00000000000000000000000001', 'acc_00000000000000000000000002'];
const GONE = { code: 'provider_quota', details: { ownText: true } };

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

  const y = lab(t);
  y.signedIn(ONE);
  y.logins.begins(ONE, () => Promise.reject(new Error('it does not end')));
  await y.logins.signOut(ONE);
  assert.equal(existsSync(y.logins.folder(ONE)), false);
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
