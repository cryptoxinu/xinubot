import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ConnectionView, JsonObject, SignInCard } from '@xinu/proto';
import { computerOf } from '../../src/browser/tabs.ts';
import { SITE, SITES, SiteAccounts } from '../../src/connections/sites.ts';
import type { EngineSignals } from '../../src/engine/types.ts';
import type { Grants } from '../../src/policy/types.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { openSites, testChrome } from '../support/browser-lab.ts';
import { cards, says } from '../support/browser-turns.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { sign } from '../support/choice.ts';
import { app } from '../support/connections-journey.ts';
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

/** The real provider on the real store, with accounts of one shop as naming the site makes them. */
function lab(t: TestContext) {
  const s = tempStore(t);
  const told: string[] = [];
  const note = (what: string) => (_t: unknown, account: string) => void told.push(`${what} ${account}`);
  const sites = new SiteAccounts({
    ...{ clock: s.clock, store: () => s.store, audit: () => null },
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
    isSame?: boolean,
  ) => s.store.tx((x) => sites.signedIn(x, account, w, from, isSame));
  const fails = (account: string, reason: 'expired' | 'rejected'): void =>
    s.store.tx((x) => {
      sites.reportFailure(x, account, reason);
    });
  return { s, sites, told, put, row, signIn, fails };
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

test('sites.same_word: where the site names nobody the owner’s word keeps the account, its bots and its login', (t) => {
  const x = lab(t);
  x.put(FIRST);
  assert.equal(x.signIn(FIRST, null, 1, true), 2, 'nobody was there of whom it could be true');
  const note = { item: 'itm_1', kept: { item: 'itm_1', version: 1 } };
  const keep = (): void =>
    x.s.store.tx((tx) => {
      const sql = "UPDATE accounts SET config = json_set(config, '$.item', ?, '$.kept', json(?)) WHERE id = ?";
      tx.prepare(sql).run([note.item, JSON.stringify(note.kept), FIRST]);
    });
  const itsNote = () => {
    const { item, kept } = x.row(FIRST).config;
    return { item, kept };
  };
  keep();
  assert.equal(x.signIn(FIRST, null, 2, true), 2);
  assert.deepEqual(itsNote(), note);
  assert.ok(!x.told.some((w) => /^(binding|grants)/.test(w)), 'nothing that waits for it ends');
  assert.equal(x.signIn(FIRST, null, 1, true), null, 'it is another account since');

  // They say that it is another one, or nothing.
  assert.equal(x.signIn(FIRST, null, 2), 3);
  assert.deepEqual(itsNote(), { item: null, kept: null }, 'the login was that of the one before');
  assert.ok(x.told.includes(`binding ${FIRST}`) && x.told.includes(`grants ${FIRST}`));

  // A name that the site shows says more than the owner, and one that was seen is not forgotten by a page without it.
  assert.equal(x.signIn(FIRST, who('alex'), 3, true), 4);
  keep();
  assert.equal(x.signIn(FIRST, null, 4, true), 4);
  assert.deepEqual([x.sites.owns(FIRST, who('alex')), itsNote()], [true, note]);
  assert.equal(x.signIn(FIRST, who('sam'), 4, true), null);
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

test('sites.folder: when the first account of a site goes, the next one takes its folder and signs in anew', (t) => {
  const x = lab(t);
  const gone = (account: string): void =>
    x.s.store.tx((tx) => void tx.prepare('DELETE FROM accounts WHERE id = ?').run([account]));
  for (const [n, account] of [FIRST, SECOND, HOME].entries()) {
    x.put(account);
    x.signIn(account, who(`person ${n}`));
  }
  gone(SECOND);
  assert.deepEqual([x.row(FIRST).state, x.row(HOME).state], ['ok', 'ok']);
  const { rev } = x.row(HOME);
  gone(FIRST);
  assert.deepEqual([x.row(HOME).state, x.row(HOME).rev], ['needs_sign_in', Number(rev) + 1]);
  x.put(FIRST, 'work', 'https://other.example.com');
  x.signIn(HOME, who('person 2'));
  gone(FIRST);
  assert.equal(x.row(HOME).state, 'ok', 'another site has nothing to do with it');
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

test(
  'sites.daemon: two accounts at one site from the phone to the page, each with cookies of its own',
  { skip: noChrome },
  async (t) => {
    openSites(t);
    const web = await startFixtureWeb(t);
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
    const made: string[] = [];
    const turns = [0, 1].flatMap((n): Turn[] => [
      {
        get events() {
          return signsIn({ account: made[n] ?? '' }).events;
        },
      },
      says('You are signed in.'),
    ]);
    const d = await wholeDaemon(t, turns, { web, browser: testChrome(web) });
    assert.equal(await d.host.need('browser'), 'ready');
    const phone = app(d.phone);
    for (const [address, label] of [
      [`${SHOP}/orders`, 'Mine'],
      ['https://www.shop.example.com', 'At work'],
    ] as const)
      made.push((await addSite(d, address, { label })).id);
    const [first = '', second = ''] = made;
    assert.deepEqual(
      d.rows("SELECT origin_url FROM accounts WHERE kind = 'site'").map((r) => r['origin_url']),
      [SHOP, SHOP],
      'both spellings are one site',
    );
    const seen = await phone.view(first);
    assert.deepEqual([seen?.words, seen?.next, seen?.bots], ['not_finished', 'live_view', []]);

    const signedIn = async (account: string, person: string): Promise<void> => {
      // The owner says which bot may use it, by the key that the page names.
      const key = (await phone.view(account))?.botsKey ?? assert.fail('no key for its bots');
      const shown = await d.phone.change('POST', '/policy/pending', {
        items: [{ kind: 'thing_setting', key, value: ['primary'] }],
      });
      const { pendingId, diffDigest, policyVersion } = shown as Record<string, string | number>;
      await sign(d, { kind: 'policy', pendingId, diffDigest, policyVersion } as JsonObject);
      assert.deepEqual((await phone.view(account))?.bots, ['primary']);

      next = null;
      const before = web.asked.length;
      const state = await d.ask(await d.thread(), 'Sign in to my shop please.');
      assert.equal(state, 'needs_owner', textOf(d.script.seen.at(-1)).slice(-800));
      const cookies = web.asked.slice(before).map((q) => q.headers['cookie'] ?? '');
      assert.ok(cookies.length > 0 && cookies.every((c) => c === ''), 'nobody else is signed in there');
      next = person;
      const card = cards(d, 'sign_in').find((c) => c['state'] === 'open');
      const [kept] = d.rows('SELECT body FROM cards WHERE id = ?', String(card?.['id']));
      const { of, site, name } = JSON.parse(String(kept?.['body'])) as SignInCard;
      const label = account === first ? 'Mine' : 'At work';
      const { tab, until } = site ?? assert.fail('the card names no page');
      assert.deepEqual([of, name], ['site', undefined], 'it is no plan of a company of models');
      assert.deepEqual(site, { label, address: SHOP, computer: 'cmp_browser_personal', tab, until });
      assert.equal(d.host.port('browserComputers').shown(computerOf('personal'), tab)?.tab, tab);
      await d.phone.change('POST', `/cards/${String(card?.['id'])}/answer`, { answer: { action: 'done' } });
      const run = String(d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
      assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
      assert.equal((await phone.view(account))?.words, 'working');
    };
    await signedIn(first, 'mine');
    await signedIn(second, 'work');
    d.script.check();
    assert.equal((await phone.view(first))?.words, 'working', 'the first one stays as it was');

    // Its turn at the site is over: Connections says so, and asks with no card, which could open no page.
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

    // The first one goes, and takes its row alone with it.
    await d.phone.change('DELETE', `/accounts/${first}`);
    await until('it is gone', () => d.rows('SELECT id FROM accounts WHERE id = ?', first).length === 0);
    assert.equal((await phone.view(second))?.label, 'At work');
  },
);
