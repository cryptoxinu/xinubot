import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ConnectionView, JsonObject, SignInAnswer, SignInCard } from '@xinu/proto';
import { Sites } from '../../src/browser/sites.ts';
import { computerOf } from '../../src/browser/tabs.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import { SITE, SITES, SiteAccounts } from '../../src/connections/sites.ts';
import type { ConnectionReason } from '../../src/connections/types.ts';
import type { EngineSignals } from '../../src/engine/types.ts';
import type { Grants } from '../../src/policy/types.ts';
import { emptyRegistries, registeringAs } from '../../src/registry.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { openSites, testChrome } from '../support/browser-lab.ts';
import { browser, cards, says } from '../support/browser-turns.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { sign } from '../support/choice.ts';
import { app } from '../support/connections-journey.ts';
import { PUBLIC } from '../support/fake-network.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempStore } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const SHOP = 'https://shop.example.com';
const id = (n: number): string => `acc_${String(n).padStart(26, '0')}`;
const [FIRST, SECOND, HOME] = [id(1), id(2), id(3)];
const who = (principal: string, service = SHOP) => ({ service, principal, shown: principal });

/** What holds a new account back, as a restore does whose backup is not proven yet. */
const heldFor = (why: ConnectionReason, fn: () => void): void => {
  registeringAs('test', () => {
    registerConnectGuard('sites-of-the-test', () => why);
  });
  try {
    fn();
  } finally {
    emptyRegistries();
  }
};

/** The real provider on the real store, with accounts of one shop as naming the site makes them. */
function lab(t: TestContext) {
  const s = tempStore(t);
  const told: string[] = [];
  const note = (what: string) => (_t: unknown, account: string) => void told.push(`${what} ${account}`);
  const sites = new SiteAccounts({
    ...{ clock: s.clock, store: () => s.store, audit: () => null, newId: s.newId },
    signals: () =>
      ({
        bindingChanged: note('binding'),
        limitChanged: () => void told.push('look'),
      }) as unknown as EngineSignals,
    grants: () => ({ suspendAccount: note('grants') }) as unknown as Grants,
    holds: () => ({ hold: note('hold'), release: note('release') }),
  });
  const put = (account: string, space = 'work', origin = SHOP): void =>
    s.store.tx(
      (x) =>
        void x
          .prepare(
            `INSERT INTO accounts (id, space, kind, label, origin_url, state, paused, binding, generation, rev, config,
               created_at) VALUES (?, ?, 'site', 'shop.example.com', ?, 'needs_sign_in', 0, 1, 1, 1, '{"namedTo":["primary"]}', 0)`,
          )
          .run([account, space, origin]),
    );
  const row = (account: string) => {
    const r = s.store.readTx((x) => x.prepare('SELECT * FROM accounts WHERE id = ?').get([account]));
    const config = JSON.parse(String(r?.['config'])) as JsonObject & { connection?: JsonObject };
    return {
      state: r?.['state'],
      binding: r?.['binding'],
      key: r?.['identity_key'],
      rev: r?.['rev'],
      config,
    };
  };
  const signIn = (
    account: string,
    w: ReturnType<typeof who> | null,
    from = Number(row(account).binding),
    o: { same?: boolean; attempt?: string } = {},
  ) => s.store.tx((x) => sites.signedIn(x, account, w, from, o));
  const begins = (account: string): void =>
    s.store.tx((x) => {
      sites.begins(x, account);
    });
  const fails = (account: string, reason: 'expired' | 'rejected'): void =>
    s.store.tx((x) => {
      sites.reportFailure(x, account, reason);
    });
  return { s, sites, told, put, row, signIn, begins, fails };
}

test('sites.one_person: the first who signs in is whose account it is, and nobody else gets in', (t) => {
  const x = lab(t);
  x.put(FIRST);
  assert.equal(x.sites.owns(FIRST, who('alex')), null);
  assert.equal(x.signIn(FIRST, who('alex')), 1);
  const { state, binding, config } = x.row(FIRST);
  assert.deepEqual([state, binding, config.connection?.['shown']], ['ok', 1, 'alex']);
  assert.deepEqual(config['namedTo'], ['primary'], 'what others keep in the row stays');
  assert.deepEqual([x.sites.owns(FIRST, who('alex')), x.sites.owns(FIRST, who('sam'))], [true, false]);

  const before = x.row(FIRST);
  assert.equal(x.signIn(FIRST, who('sam')), null);
  assert.equal(x.signIn(FIRST, who('alex'), 7), null, 'it is another account since');
  assert.deepEqual(x.row(FIRST), before);
  assert.deepEqual([x.sites.owns(id(9), who('alex')), x.signIn(id(9), who('alex'), 1)], [false, null]);
  assert.equal(x.signIn(FIRST, who('alex')), 1, 'the same person once more');
  assert.deepEqual(x.told, [`release ${FIRST}`, 'look', `release ${FIRST}`, 'look']);
});

test('sites.no_name: a site that names nobody is a new account each time, and what waited for the old one ends', (t) => {
  const x = lab(t);
  x.put(FIRST);
  assert.equal(x.signIn(FIRST, null), 2);
  assert.ok(!x.told.includes(`binding ${FIRST}`), 'nobody was there before');
  assert.equal(x.signIn(FIRST, null, 1), null);
  assert.equal(x.signIn(FIRST, null), 3);
  assert.ok(x.told.includes(`binding ${FIRST}`) && x.told.includes(`grants ${FIRST}`));
  assert.equal(x.signIn(FIRST, who('alex')), 4, 'whether it was this person before nobody can tell');
  assert.equal(x.sites.owns(FIRST, who('alex')), true);
});

test('sites.same: where the site names nobody, the word of the owner keeps what waited for that person', (t) => {
  const x = lab(t);
  x.put(FIRST);
  assert.equal(x.signIn(FIRST, null, 1, { same: true }), 2, 'nobody was there before, so it is nobody again');
  x.begins(FIRST);
  assert.equal(x.signIn(FIRST, null, 2, { same: true }), 2);
  assert.ok(!x.told.includes(`binding ${FIRST}`) && !x.told.includes(`grants ${FIRST}`));
  x.begins(FIRST);
  assert.equal(x.signIn(FIRST, null, 2), 3, 'without it somebody else may be there');
  assert.ok(x.told.includes(`binding ${FIRST}`) && x.told.includes(`grants ${FIRST}`));
  // Where the site does say who it is, no word stands against that.
  x.put(SECOND);
  x.signIn(SECOND, who('alex'));
  assert.equal(x.signIn(SECOND, who('sam'), 1, { same: true }), null);
  assert.equal(x.signIn(SECOND, null, 1, { same: true }), 2, 'it named somebody before and now nobody');
});

test('sites.confirmed: a password prompt ends the owner’s confirmation until they confirm again', (t) => {
  const x = lab(t);
  x.put(FIRST);
  const sites = new Sites({ clock: x.s.clock, store: () => x.s.store, connections: () => x.sites });
  const current = () => sites.need(FIRST, { runId: null, space: 'work', signingIn: true });
  assert.equal(sites.isConfirmed(current()), false);
  assert.equal(x.signIn(FIRST, null), 2);
  const before = current();
  assert.equal(sites.isConfirmed(before), true);
  sites.signedOut(FIRST);
  assert.equal(sites.isConfirmed(before), false, 'a password prompt ends the earlier confirmation');
  assert.equal(sites.isConfirmed(current()), false);
  x.s.reopen();
  assert.equal(sites.isConfirmed(current()), false);
  const again = x.s.store.tx((tx) =>
    sites.claim(tx, { account: FIRST, binding: before.binding, who: null, same: true }),
  );
  assert.deepEqual(again, { from: 2, to: 2 });
  assert.equal(sites.isConfirmed(current()), true);
  x.s.store.tx((tx) => sites.refused(tx, FIRST));
  assert.equal(sites.isConfirmed(before), false);
});

test('sites.begins: from the first moment of a sign-in nobody counts as signed in, also after a new start', (t) => {
  const x = lab(t);
  x.put(FIRST);
  x.signIn(FIRST, who('alex'));
  x.begins(FIRST);
  const during = x.row(FIRST);
  assert.deepEqual([during.state, during.config.connection?.['reason']], ['needs_sign_in', 'expired']);
  assert.ok(x.told.includes(`hold ${FIRST}`));
  x.s.reopen();
  assert.equal(x.row(FIRST).state, 'needs_sign_in');
  assert.equal(x.signIn(FIRST, who('sam')), null);
  assert.equal(x.row(FIRST).state, 'needs_sign_in', 'somebody else confirms nothing');
  assert.equal(x.signIn(FIRST, who('alex')), 1);
  x.s.store.tx((tx) => tx.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([FIRST]));
  assert.throws(() => x.begins(FIRST), { code: 'paused' });
  assert.equal(x.signIn(FIRST, who('alex')), null, 'the owner has paused it meanwhile');
});

test('sites.guard: after a restore no new account is made or claimed, and one that was in use comes back', (t) => {
  const x = lab(t);
  x.put(FIRST);
  x.put(SECOND);
  x.signIn(FIRST, who('alex'));
  const before = x.row(SECOND);
  const add = () =>
    x.s.store.tx((tx) => x.sites.add(tx, { space: 'work', origin: SHOP, namedTo: ['primary'] }));
  heldFor('restore_not_proven', () => {
    assert.throws(add, /restore_not_proven/);
    assert.throws(() => x.begins(SECOND), /restore_not_proven/);
    assert.equal(x.signIn(SECOND, who('sam')), null);
    assert.deepEqual(x.row(SECOND), before);
    x.begins(FIRST);
    assert.equal(x.signIn(FIRST, who('alex')), 1);
  });
  assert.equal(x.s.store.readTx((r) => r.prepare('SELECT count(*) AS n FROM accounts').get([]))?.['n'], 2);
  assert.match(add(), /^acc_/);
});

test('sites.several: two accounts at one site are two people, and one person is one account in all spaces', (t) => {
  const x = lab(t);
  x.put(FIRST);
  x.put(SECOND);
  x.put(HOME, 'personal', 'https://www.shop.example.com');
  assert.equal(x.signIn(FIRST, who('alex')), 1);
  assert.equal(x.sites.owns(SECOND, who('alex')), false);
  assert.equal(x.signIn(SECOND, who('alex')), null);
  assert.equal(x.signIn(HOME, who('alex', 'https://www.shop.example.com')), null);
  assert.equal(x.row(SECOND).state, 'needs_sign_in');
  assert.equal(x.signIn(SECOND, who('alex at work')), 1);
  x.fails(SECOND, 'expired');
  assert.deepEqual([x.row(FIRST).state, x.row(SECOND).state], ['ok', 'needs_sign_in']);
  assert.equal(x.sites.owns(SECOND, who('alex at work')), true, 'it stays theirs');
});

test('sites.transaction: what the caller takes back never was, and nobody hears of it', (t) => {
  const x = lab(t);
  x.put(FIRST);
  const before = x.row(FIRST);
  assert.throws(() =>
    x.s.store.tx((tx) => {
      assert.equal(x.sites.signedIn(tx, FIRST, who('alex'), 1), 1);
      throw new Error('the card could not be closed');
    }),
  );
  assert.deepEqual(x.row(FIRST), before);
  assert.ok(!x.told.includes('look'));
  assert.equal(x.sites.owns(FIRST, who('alex')), null);
});

test('sites.failure: a sign-in that is over or wrong waits for its owner, once', (t) => {
  const x = lab(t);
  x.put(FIRST);
  const before = x.row(FIRST);
  x.fails(FIRST, 'rejected');
  assert.deepEqual(x.row(FIRST), before, 'nobody was signed in there');
  x.signIn(FIRST, who('alex'));
  x.fails(FIRST, 'expired');
  const lost = x.row(FIRST);
  assert.deepEqual([lost.state, lost.config.connection?.['reason']], ['needs_sign_in', 'expired']);
  x.fails(FIRST, 'expired');
  assert.deepEqual(x.row(FIRST), lost);
  assert.equal(x.told.filter((w) => w === `hold ${FIRST}`).length, 1);
  x.fails(FIRST, 'rejected');
  assert.equal(x.row(FIRST).config.connection?.['reason'], 'key_rejected');
  x.signIn(FIRST, who('alex'));
  assert.deepEqual(
    [x.row(FIRST).state, x.row(FIRST).config.connection?.['reason']],
    ['ok', undefined],
    'it works again',
  );
  x.s.store.tx((tx) => tx.prepare("UPDATE accounts SET state = 'removing' WHERE id = ?").run([FIRST]));
  x.fails(FIRST, 'expired');
  assert.equal(x.row(FIRST).state, 'removing');
  assert.equal(x.signIn(FIRST, who('alex')), null);
});

test('sites.known_login: the login that is noted for an account goes when it may be another person', (t) => {
  const x = lab(t);
  x.put(FIRST);
  const note = (): void =>
    x.s.store.tx(
      (tx) =>
        void tx
          .prepare("UPDATE accounts SET config = json_set(config, '$.kept', json(?)) WHERE id = ?")
          .run(['{"item":"itm_1","version":1}', FIRST]),
    );
  const isNoted = (): boolean => x.row(FIRST).config['kept'] !== undefined;
  x.signIn(FIRST, null);
  note();
  x.signIn(FIRST, null, undefined, { same: true });
  assert.equal(isNoted(), true, 'the owner says that it is the same person');
  x.signIn(FIRST, null);
  assert.equal(isNoted(), false, 'nobody says so');
  x.signIn(FIRST, who('alex'));
  note();
  x.signIn(FIRST, who('alex'));
  assert.equal(isNoted(), true, 'the site says who it is');
});

test('sites.tried_login: a login that waits for the owner’s word is known by their word about that very use alone', (t) => {
  const way = (item: string) => ({ item, version: 1, loginUrl: null, flow: ['a page'] });
  /** The login of before, and one that the use `act_1` of the vault has typed since. */
  const lies = (isFirst: boolean) => {
    const x = lab(t);
    x.put(FIRST);
    if (!isFirst) x.signIn(FIRST, null);
    const tried = { ...way('itm_new'), binding: Number(x.row(FIRST).binding), attempt: 'act_1' };
    // Each is set as `noteWay` does it. A `json_patch` would take a `loginUrl` of null out of it.
    const note = (key: 'kept' | 'tried', of: JsonObject): void =>
      x.s.store.tx(
        (tx) =>
          void tx
            .prepare(`UPDATE accounts SET config = json_set(config, '$.${key}', json(?)) WHERE id = ?`)
            .run([JSON.stringify(of), FIRST]),
      );
    if (!isFirst) note('kept', way('itm_old'));
    note('tried', tried);
    return (o: { same?: boolean; attempt?: string }): unknown[] => {
      assert.notEqual(x.signIn(FIRST, null, undefined, o), null);
      const { kept, tried: left } = x.row(FIRST).config;
      return [kept, left];
    };
  };
  assert.deepEqual(lies(true)({ attempt: 'act_1' }), [way('itm_new'), undefined], 'the first one there');
  assert.deepEqual(lies(true)({ attempt: 'act_2' }), [undefined, undefined], 'said of another use');
  assert.deepEqual(lies(true)({}), [undefined, undefined], 'nobody said it of this login');
  assert.deepEqual(
    lies(false)({ same: true, attempt: 'act_1' }),
    [way('itm_new'), undefined],
    'the same person',
  );
  assert.deepEqual(lies(false)({ same: true }), [way('itm_old'), undefined], 'the same, by another login');
  assert.deepEqual(lies(false)({ attempt: 'act_1' }), [undefined, undefined], 'somebody else');
  assert.deepEqual(lies(false)({}), [undefined, undefined], 'somebody else, and nobody said of what');
});

test('sites.alone: when an account of a site goes, not one word of the others changes', (t) => {
  const x = lab(t);
  const gone = (account: string): void =>
    x.s.store.tx((tx) => void tx.prepare('DELETE FROM accounts WHERE id = ?').run([account]));
  for (const [n, account] of [FIRST, SECOND, HOME].entries()) {
    x.put(account);
    x.signIn(account, who(`person ${n}`));
  }
  const all = () =>
    x.s.store.readTx((r) => r.prepare('SELECT * FROM accounts ORDER BY id').all([])).map((r) => ({ ...r }));
  const before = all();
  assert.deepEqual(
    before.map((r) => r['state']),
    ['ok', 'ok', 'ok'],
  );
  gone(FIRST);
  assert.deepEqual(all(), before.slice(1), 'the first one too');
  gone(SECOND);
  assert.deepEqual(all(), before.slice(2));
});

test('sites.profiles_migrated: the first account of a site signs in once more, and the further ones go on', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_a_profile_for_each_account.sql'));
  assert.ok(mine > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const OTHER = id(4);
  old.raw((db) => {
    const add =
      db.prepare(`INSERT INTO accounts (id, space, kind, label, origin_url, state, paused, identity_key, binding,
      generation, rev, config, created_at) VALUES (?, 'work', ?, 'Shop', ?, ?, 0, ?, 4, 7, 9, ?, 5)`);
    const used = JSON.stringify({ connection: { service: SITE, inForce: 2, since: 1, deadlines: [] } });
    add.run(FIRST, 'site', SHOP, 'ok', 'alex', used);
    add.run(SECOND, 'site', SHOP, 'ok', 'sam', used);
    // Made by naming the site: until here it stood in no list of the owner.
    add.run(HOME, 'site', 'https://club.example.com', 'needs_sign_in', null, '{"namedTo":["primary"]}');
    add.run(OTHER, 'mail', null, 'ok', 'mail', '{}');
  });
  tempStore(t, { dir: old.dir }).raw((db) => {
    const rows = db.prepare('SELECT * FROM accounts ORDER BY id').all();
    const seen = rows.map((r) => {
      const { connection } = JSON.parse(String(r['config'])) as { connection?: JsonObject };
      const { service, inForce, reason } = connection ?? {};
      return [r['state'], r['binding'], r['generation'], r['rev'], service, inForce, reason];
    });
    assert.deepEqual(seen, [
      ['needs_sign_in', 4, 8, 10, SITE, 2, 'expired'],
      ['ok', 4, 7, 9, SITE, 2, undefined],
      ['needs_sign_in', 4, 7, 9, SITE, 1, 'expired'],
      ['ok', 4, 7, 9, undefined, undefined, undefined],
    ]);
    assert.equal(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'accounts_next_of_a_site'").get(),
      undefined,
    );
    // What a run has read is known after its steps are gone, by the name of before and by the one of now.
    db.exec('PRAGMA foreign_keys = OFF');
    const step = db.prepare(`INSERT INTO steps (id, run_id, n, kind, labels, status, started_at, created_at)
      VALUES (?, 'run_00000000000000000000000001', ?, 'tool', ?, 'succeeded', 0, 0)`);
    for (const [n, source] of [`account:${FIRST}`, SECOND, `${OTHER}/a-letter`, 'account:else'].entries())
      step.run(`stp_${String(n).padStart(26, '0')}`, n + 1, JSON.stringify({ privateSources: [source] }));
    db.exec('DELETE FROM steps');
    assert.deepEqual(
      db
        .prepare('SELECT account_id FROM run_accounts ORDER BY account_id')
        .all()
        .map((r) => r['account_id']),
      [FIRST, SECOND, OTHER],
    );
  });
});

test('sites.migrated: the account of a daemon that was in use stays, and a second one of its site fits in', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_accounts_of_a_site.sql'));
  assert.ok(mine > 0);
  const add = `INSERT INTO accounts (id, space, kind, label, origin_url, state, paused, identity_key, binding, generation,
    rev, config, created_at) VALUES (?, 'work', 'site', 'Shop', '${SHOP}', 'ok', 0, ?, 4, 7, 9, '{"a":1}', 5)`;
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const before = old.raw((db) => {
    db.prepare(add).run(FIRST, 'alex');
    assert.throws(() => db.prepare(add).run(SECOND, 'sam'), /UNIQUE/);
    return db.prepare('SELECT * FROM accounts').all();
  });
  tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) }).raw((db) => {
    assert.deepEqual(db.prepare('SELECT * FROM accounts').all(), before);
    db.prepare(add).run(SECOND, 'sam');
    assert.throws(() => db.prepare(add).run(HOME, 'alex'), /UNIQUE/, 'one person is one account');
  });
});

const signsIn = (args: JsonObject): Turn => ({
  events: [{ tool_call: { name: 'sign_in', args: { op: 'sign_in', ...args } } }, { stop: 'tool_calls' }],
});
const addSite = async (d: WholeDaemon, address: string, more: JsonObject = {}): Promise<ConnectionView> => {
  const made = await d.phone.change('POST', '/accounts', {
    ...{ service: SITE, space: 'personal', definition: { address }, ...more },
  });
  const [view] = made['accounts'] as unknown as ConnectionView[];
  return view ?? assert.fail('nothing was made');
};

test('sites.off: the build as it ships offers no site, takes none, and says that nobody can sign in yet', async (t) => {
  assert.equal(SITES.open, false);
  const web = await startFixtureWeb(t);
  const d = await wholeDaemon(t, [signsIn({ site: SHOP }), says('I cannot sign in there yet.')], {
    ...{ web, browser: testChrome(web) },
  });
  assert.equal(await d.host.need('browser'), 'ready');
  assert.equal(d.host.optional('siteConnections'), null);
  const { services } = await app(d.phone).list();
  assert.deepEqual(
    services.filter((s) => s.signIn === 'live_view'),
    [],
  );
  await assert.rejects(addSite(d, SHOP), { code: 'invalid_argument' });
  assert.equal(await d.ask(await d.thread(), `Sign in to ${SHOP} please.`), 'succeeded');
  d.script.check();
  assert.match(textOf(d.script.seen.at(-1)), /not in this build yet|cannot use a site as the owner yet/);
  assert.deepEqual(d.rows("SELECT id FROM accounts WHERE kind = 'site' AND origin_url IS NOT NULL"), []);
  assert.deepEqual(cards(d, 'sign_in'), []);
});

test('sites.named: a site where the owner lets a bot sign in stands in Connections from then on, and can be removed there', async (t) => {
  openSites(t);
  const web = await startFixtureWeb(t);
  const d = await wholeDaemon(t, [signsIn({ site: SHOP }), says('There is no Chrome here.')], {
    ...{ web, browser: { ...testChrome(web), app: () => null } },
  });
  assert.equal(await d.host.need('browser'), 'ready');
  // Nobody reads their words here, so there is one sheet, and before the yes no login is begun.
  assert.equal(await d.ask(await d.thread(), `Sign in to ${SHOP} please.`), 'needs_owner');
  const phone = app(d.phone);
  const listed = async () => (await phone.list()).accounts.filter((a) => a.service === SITE);
  assert.deepEqual(await listed(), []);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  const all = await listed();
  assert.deepEqual(
    all.map((a) => [a.label, a.words, a.next, a.bots]),
    [['shop.example.com', 'not_finished', 'live_view', ['primary']]],
  );
  const { id: account } = all[0] ?? assert.fail();
  await d.phone.change('DELETE', `/accounts/${account}`);
  await until('it is gone', () => d.rows('SELECT id FROM accounts WHERE id = ?', account).length === 0);
});

test('sites.address: only the address of a public site makes an account', async (t) => {
  openSites(t);
  const d = await wholeDaemon(t, []);
  for (const address of [
    ...['http://shop.example.com', 'shop.example.com', 'https://me@shop.example.com', ''],
    ...['https://localhost', 'https://127.0.0.1/admin'],
  ])
    await assert.rejects(addSite(d, address), { code: 'invalid_argument' }, address);
  await assert.rejects(addSite(d, SHOP, { service: 'weather' }), { code: 'invalid_argument' });
  assert.deepEqual(d.rows("SELECT id FROM accounts WHERE kind = 'site'"), []);
});

test('sites.row: Connections shows whose account a site is, and says without a card that it ended', async (t) => {
  openSites(t);
  const d = await wholeDaemon(t, []);
  const phone = app(d.phone);
  const { id: account } = await addSite(d, `${SHOP}/orders`, { label: 'Mine' });
  const [row] = d.rows('SELECT origin_url, state, binding FROM accounts WHERE id = ?', account);
  assert.deepEqual({ ...row }, { origin_url: SHOP, state: 'needs_sign_in', binding: 1 });
  const sites = d.host.port('siteConnections');
  assert.notEqual(
    d.store.tx((x) => sites.signedIn(x, account, who('alex'), 1)),
    null,
  );
  assert.deepEqual([sites.owns(account, who('alex')), sites.owns(account, who('sam'))], [true, false]);
  const { botsKey, bots } = (await phone.view(account)) ?? {};
  assert.deepEqual(
    [botsKey, bots],
    [`browser.account.${account}`, []],
    'no bot, until the owner signs a list',
  );
  assert.equal((await phone.view(account))?.words, 'working');
  d.store.tx((x) => {
    sites.reportFailure(x, account, 'expired');
  });
  await assert.rejects(phone.check(account), { code: 'conflict' });
  const lost = await phone.view(account);
  assert.deepEqual([lost?.words, lost?.reason, lost?.next], ['needs_you', 'expired', 'live_view']);
  // Whatever the owner does to another connection brings all cards in line with the rows, and there is a chat for them.
  await d.thread();
  const { id: other } = await addSite(d, SHOP, { label: 'At work' });
  await d.phone.change('POST', `/accounts/${other}/pause`);
  assert.deepEqual(cards(d, 'sign_in'), [], 'a card from here could open no page');
});

/** One line, so that the last answer of the model's tools can be searched. */
const seenLast = (d: WholeDaemon): string => textOf(d.script.seen.at(-1)).replaceAll('\\"', '"');

test(
  'sites.daemon: two accounts at one site from the phone to the page, each with cookies of its own',
  { skip: noChrome },
  async (t) => {
    openSites(t);
    const web = await startFixtureWeb(t);
    // The second address of the same site.
    web.net.names.set('www.shop.example.com', [PUBLIC.a]);
    // Who signs in next. The site shows no name, and gives whoever is let in a cookie.
    let next: string | null = null;
    web.set('/', (_n, q) => {
      const has = /member=(\w+)/.exec(String(q.headers['cookie'] ?? ''))?.[1] ?? next;
      return has === null
        ? { body: '<title>Login</title><form><input type=password aria-label=Password></form>' }
        : {
            headers: { 'content-type': 'text/html', 'set-cookie': `member=${has}; Path=/; Secure` },
            body: `<title>Club</title><h1>Orders of ${has}</h1>`,
          };
    });
    /** What the model does next. */
    let turns: Turn[] = [];
    const d = await wholeDaemon(t, () => turns.shift(), { web, browser: testChrome(web) });
    assert.equal(await d.host.need('browser'), 'ready');
    const phone = app(d.phone);
    const opens = (account: string): Turn => browser({ op: 'open', url: `${addressOf(account)}/`, account });
    const [first, second] = [
      (await addSite(d, `${SHOP}/orders`, { label: 'Mine' })).id,
      (await addSite(d, 'https://www.shop.example.com', { label: 'At work' })).id,
    ];
    function addressOf(account: string): string {
      return account === first ? SHOP : 'https://www.shop.example.com';
    }
    assert.deepEqual(
      d.rows("SELECT origin_url FROM accounts WHERE kind = 'site' ORDER BY id").map((r) => r['origin_url']),
      [addressOf(first), addressOf(second)],
      'each keeps the address that was asked for',
    );
    const seen = await phone.view(first);
    assert.deepEqual([seen?.words, seen?.next, seen?.bots], ['not_finished', 'live_view', []]);

    /** The owner signs a setting of one thing. */
    const sets = async (key: string, value: string[] | boolean): Promise<void> => {
      const shown = await d.phone.change('POST', '/policy/pending', {
        items: [{ kind: 'thing_setting', key, value }],
      });
      const { pendingId, diffDigest, policyVersion } = shown as Record<string, string | number>;
      await sign(d, { kind: 'policy', pendingId, diffDigest, policyVersion } as JsonObject);
    };
    /** The owner says which bots may use it, by the key that the page names. */
    const allow = async (account: string, bots: string[]): Promise<void> => {
      await sets((await phone.view(account))?.botsKey ?? assert.fail('no key for its bots'), bots);
      assert.deepEqual((await phone.view(account))?.bots, bots);
    };
    const openCard = () => cards(d, 'sign_in').find((c) => c['state'] === 'open');
    const bodyOf = (card: string): SignInCard =>
      JSON.parse(String(d.rows('SELECT body FROM cards WHERE id = ?', card)[0]?.['body'])) as SignInCard;
    const done = (card: string, more: JsonObject = {}) =>
      d.phone.change('POST', `/cards/${card}/answer`, { answer: { action: 'done', ...more } });

    const signedIn = async (account: string, person: string): Promise<void> => {
      await allow(account, ['primary']);
      next = null;
      const before = web.asked.length;
      turns = [signsIn({ account }), says('You are signed in.')];
      const state = await d.ask(await d.thread(), 'Sign in to my shop please.');
      assert.equal(state, 'needs_owner', seenLast(d).slice(-800));
      const cookies = web.asked.slice(before).map((q) => q.headers['cookie'] ?? '');
      assert.ok(cookies.length > 0 && cookies.every((c) => c === ''), 'nobody else is signed in there');
      next = person;
      const card = String(openCard()?.['id']);
      const { of, site, name } = bodyOf(card);
      const label = account === first ? 'Mine' : 'At work';
      const { tab, until: end } = site ?? assert.fail('the card names no page');
      assert.deepEqual([of, name], ['site', undefined], 'it is no plan of a company of models');
      assert.deepEqual(site, {
        ...{ label, address: addressOf(account), computer: 'cmp_browser_personal', tab, until: end },
      });
      assert.equal(d.host.port('browserComputers').shown(computerOf('personal'), tab)?.tab, tab);
      await done(card);
      const run = String(d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
      assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
      assert.equal((await phone.view(account))?.words, 'working');
      next = null;
    };
    /** What the bot reads there, by the cookie of that account alone. */
    const reads = async (account: string): Promise<string> => {
      turns = [opens(account), says('That is all.')];
      assert.equal(
        await d.ask(await d.thread(), 'Look at my orders.'),
        'succeeded',
        d.lines.slice(-8).join(''),
      );
      return seenLast(d);
    };
    await signedIn(first, 'mine');
    await signedIn(second, 'work');
    assert.equal((await phone.view(first))?.words, 'working', 'the first one stays as it was');
    // The site itself says who is there, back and forth.
    assert.match(await reads(first), /Orders of mine/);
    assert.match(await reads(second), /Orders of work/);
    assert.match(await reads(first), /Orders of mine/);

    // Who may use both is asked which one, and who may use one hears nothing of the other.
    turns = [signsIn({ site: SHOP }), says('Which one?')];
    assert.equal(await d.ask(await d.thread(), `Sign in to ${SHOP}`), 'succeeded');
    assert.match(seenLast(d), /"reason":"needs_owner"[^}]*"accounts":\[.*Mine.*At work/s);
    await allow(second, []);
    turns = [signsIn({ site: SHOP }), says('You are signed in.')];
    assert.equal(await d.ask(await d.thread(), `Sign in to ${SHOP}`), 'succeeded');
    assert.match(seenLast(d), /already_signed_in/);
    assert.doesNotMatch(seenLast(d), new RegExp(`At work|${second}`));
    const refused = await reads(second);
    assert.match(refused, /may not use/);
    assert.doesNotMatch(refused, /Orders of|At work/);
    await allow(second, ['primary']);

    // Its turn at the site is over: Connections says so, and asks with no card by itself.
    const count = cards(d, 'sign_in').length;
    d.store.tx((x) => {
      d.host.port('siteConnections').reportFailure(x, second, 'expired');
    });
    const lost = await phone.view(second);
    assert.deepEqual([lost?.words, lost?.reason, lost?.next], ['needs_you', 'expired', 'live_view']);
    await assert.rejects(
      phone.check(second),
      { code: 'conflict' },
      'a look at the row makes nothing good again',
    );
    assert.equal((await phone.view(second))?.words, 'needs_you');
    assert.equal(cards(d, 'sign_in').length, count);

    // The owner signs in from there, and no bot has asked for it. Whoever taps twice gets the same page.
    const door = async (account: string) =>
      (await d.phone.change('POST', `/accounts/${account}/reauth`, {
        mode: 'sign_in',
      })) as unknown as SignInAnswer;
    const bindingOf = (account: string) =>
      d.rows('SELECT binding FROM accounts WHERE id = ?', account)[0]?.['binding'];
    const binding = bindingOf(second);
    const [page, twice] = [await door(second), await door(second)];
    assert.equal(page.status, 'on_page');
    assert.deepEqual(twice, page);
    const card = page.card ?? assert.fail('no card');
    assert.deepEqual(bodyOf(card).site, page.site);
    assert.equal(
      page.site?.asksSame,
      true,
      'the site names nobody, so the owner says whether it is the same',
    );
    const [row] = d.rows('SELECT run_id, state FROM cards WHERE id = ?', card);
    assert.deepEqual({ ...row }, { run_id: null, state: 'open' });
    await done(card, { same: true });
    await until(
      'it is over',
      () => d.rows('SELECT 1 FROM cards WHERE id = ? AND state = ?', card, 'open').length === 0,
    );
    assert.deepEqual([(await phone.view(second))?.words, bindingOf(second)], ['working', binding]);
    await until('its page is closed', () => d.host.port('signInBrowser').tabs.all.length === 0);
    assert.match(await reads(second), /Orders of work/);

    // A pause ends a page that waits, with its card, and nothing is confirmed by it.
    const paused = await door(second);
    await d.phone.change('POST', `/accounts/${second}/pause`);
    await until('its page is closed', () => d.host.port('signInBrowser').tabs.all.length === 0);
    assert.equal(openCard(), undefined);
    await assert.rejects(done(paused.card ?? ''), 'the card is over');
    await assert.rejects(door(second), { code: 'paused' });
    // To pause is free, and to go on is signed.
    await sets(`connection.${second}.paused`, false);
    assert.equal((await phone.view(second))?.words, 'needs_you');

    // It goes while its page is open, and takes its page, its card and its folder with it, and nothing of the first one.
    await door(second);
    const folder = (account: string): string => join(d.root, 'profiles', 'personal', account);
    assert.deepEqual(
      [first, second].map((a) => existsSync(folder(a))),
      [true, true],
    );
    const rowOfFirst = d.rows('SELECT * FROM accounts WHERE id = ?', first);
    await d.phone.change('DELETE', `/accounts/${second}`);
    await until('it is gone', () => d.rows('SELECT id FROM accounts WHERE id = ?', second).length === 0);
    assert.deepEqual([openCard(), d.host.port('signInBrowser').tabs.all.length], [undefined, 0]);
    assert.deepEqual(
      [first, second].map((a) => existsSync(folder(a))),
      [true, false],
    );
    assert.deepEqual(d.rows('SELECT * FROM accounts WHERE id = ?', first), rowOfFirst);
    assert.match(await reads(first), /Orders of mine/);
  },
);
