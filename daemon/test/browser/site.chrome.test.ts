import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type BrowserLab, SPACE, browserLab, factsOf, outlineOf, refIn } from '../support/browser-lab.ts';
import { Ends, noChrome } from '../support/chrome-lab.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { page } from '../support/fixture-web.ts';

const HOST = 'shop.example.org';

/** A site that shows somebody's own things to whoever has its cookie. */
describe('a site where the owner is signed in', { skip: noChrome }, () => {
  let x: BrowserLab;
  let who: string | null = 'Alex@example.com';
  const ends = new Ends();
  after(() => ends.run());
  afterEach(async () => {
    await x.clear();
    x.p.tx((t) => t.prepare("DELETE FROM accounts WHERE kind = 'site'").run([]));
  });
  before(async () => {
    x = await browserLab(ends);
    x.web.set(`${HOST}/me`, () => ({
      headers: { 'content-type': 'text/html', 'set-cookie': 'member=1; Path=/; Secure' },
      body: who === null ? '<form><input type=password></form>' : `<p id=who>${who}</p>`,
    }));
    x.web.set(`${HOST}/`, (_n, q) => ({
      body: `<title>Club</title><h1>${String(q.headers['cookie'] ?? 'no cookie')}</h1><a href="/prices">Prices</a>
        <a href="https://shop.example.com/">Elsewhere</a>`,
    }));
    x.web.set(`${HOST}/prices`, { body: page('Prices', 'Members pay 80 francs') });
    x.web.set(`${HOST}/login`, {
      body: '<title>Login</title><form><input type=password aria-label=Password></form>',
    });
  });
  const url = `https://${HOST}/`;

  test('site.identity_first, site.public_empty: the right person, and no cookie in a public tab', async () => {
    who = 'Alex@example.com';
    const account = x.site('club', HOST);
    const w = await x.p.atWork();
    const mine = await x.open(w, url, { account });
    assert.match(mine.outline, /heading "member=1"/);
    const c = await x.act(w, mine.facts, { kind: 'click', ref: refIn(mine.outline, 'link', 'Prices') });
    assert.match(outlineOf(c), /Members pay 80 francs/);
    assert.deepEqual([c.labels?.private, c.labels?.privateSources], [true, [`account:${account}`]]);
    // One tab is all there is without a list of ad hosts, and a run does not wait for itself.
    const full = await x.b(w, 'open', { url });
    refusedWith(full, 'lease_limit', /close one/);
    assert.match(words(full), new RegExp(mine.facts.tab));
    await x.b(w, 'close', { tab: mine.facts.tab });
    const open = await x.open(w, url);
    assert.match(open.outline, /heading "no cookie"/);
    await x.b(w, 'close', { tab: open.facts.tab });

    const back = await x.b(w, 'open', { url, account });
    const away = await x.act(w, factsOf(back), {
      kind: 'click',
      ref: refIn(outlineOf(back), 'link', 'Elsewhere'),
    });
    refusedWith(away, 'policy_blocked', /another site/);
    await w.end();
  });

  test('site.identity_first: nobody, somebody else, paused, or no permission: not a word of the page', async () => {
    const account = x.site('club', HOST);
    const refuse = async (code: string, why: RegExp, given = account): Promise<void> => {
      x.browser.sites.forget();
      const w = await x.p.atWork();
      const c = await x.b(w, 'open', { url, account: given });
      refusedWith(c, code, why);
      assert.doesNotMatch(words(c), /member|Club|Prices/);
      assert.equal(x.browser.tabs.ofRun(w.run.id).length, 0);
      await w.end();
    };
    who = null;
    await refuse('needs_sign_in', /nobody is signed in/);
    who = 'Sam@example.com';
    await refuse('needs_sign_in', /somebody else/);
    assert.deepEqual(x.connections.told.slice(-2), ['expired: nobody', 'expired: Sam@example.com']);
    who = 'Alex@example.com';
    x.p.tx((t) => t.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([account]));
    await refuse('paused', /paused/);
    x.p.tx((t) => t.prepare('UPDATE accounts SET paused = 0 WHERE id = ?').run([account]));
    await refuse('policy_blocked', /may not use/, x.site('other', 'blog.example.org', { allowed: false }));
  });

  test('tier0.owner_sign_in: one card, the owner signs in, and the run goes on in that tab', async () => {
    who = null;
    const account = x.site('club', HOST);
    x.browser.sites.forget();
    const w = await x.p.atWork();
    const c = await x.call(w, 'sign_in', { op: 'sign_in', account });
    assert.equal(c.wait?.needs, 'sign_in', words(c));
    const [card, ...more] = x.p.cards('sign_in').filter((k) => k.state === 'open');
    assert.ok(card !== undefined && more.length === 0);
    assert.equal(x.p.cards('approval').length, 0);
    const { tab } = said(c) as { tab: string };
    // The owner says something else: the bot may answer, sees nothing of that page, and waits for the same card.
    const told = await x.goOn(w, c, 'owner_message');
    assert.deepEqual([told.isError, said(told)['reason']], [true, 'needs_owner']);
    refusedWith(await x.b(w, 'snapshot', { tab }), 'lease_limit', /something else/);
    const again = await x.call(w, 'sign_in', { op: 'sign_in', account });
    assert.equal(again.wait?.needs, 'sign_in', words(again));
    assert.equal(x.p.cards('sign_in').filter((k) => k.state === 'open').length, 1);
    // A word typed there is the owner's, and nobody keeps it.
    const o = x.browser.tabs.get(tab);
    await o.page?.page.fill('input[type=password]', 'canary-8841');
    assert.equal(await x.browser.challenges.look(tab, { asked: true }), false, 'nobody is signed in yet');
    who = 'Alex@example.com';
    assert.equal(await x.browser.challenges.look(tab, { asked: true }), true);
    const done = await x.goOn(w, again, 'answer');
    assert.deepEqual(said(done), { ok: true, how: 'owner', tab });
    const read = await x.b(w, 'open', { url, account, tab });
    assert.match(outlineOf(read), /Prices/);
    const all = x.p.read((r) => JSON.stringify(r.prepare('SELECT * FROM events').all()));
    assert.doesNotMatch(all + x.p.f.lines.join(''), /canary-8841/);
    await x.b(w, 'close', { tab });
    const third = await x.call(w, 'sign_in', { op: 'sign_in', account });
    assert.equal(said(third)['how'], 'already_signed_in', words(third));
    await w.end();
  });

  test('signin.by_site: a site that the owner named is connected by naming it, and nothing else connects one', async () => {
    who = null;
    const site = `https://${HOST}`;
    const rows = () =>
      x.p.read((r) => r.prepare("SELECT * FROM accounts WHERE kind = 'site' ORDER BY id").all([]));
    const signIn = (w: AtWork, args: JsonObject) => x.call(w, 'sign_in', { op: 'sign_in', ...args });

    const unnamed = await x.p.atWork();
    assert.equal(said(await signIn(unnamed, { site }))['reason'], 'needs_owner');
    refusedWith(await signIn(unnamed, { site: 'https://localhost' }), 'policy_blocked', /private_address/);
    refusedWith(await signIn(unnamed, { site: 'http://shop.example.org' }), 'invalid_argument', /https/);
    refusedWith(await signIn(unnamed, {}), 'invalid_argument', /either/);
    assert.deepEqual([rows().length, x.p.cards('sign_in').filter((k) => k.state === 'open').length], [0, 0]);
    await unnamed.end();

    const thread = x.p.thread();
    x.p.say(thread, `Compare the prices at ${HOST}, I sign in there myself`);
    const w = await x.p.atWork({ thread });
    const c = await signIn(w, { site: `${site}/prices` });
    assert.equal(c.wait?.needs, 'sign_in', words(c));
    const [row, ...more] = rows();
    assert.ok(row !== undefined && more.length === 0);
    const account = String(row['id']);
    const { state, tier, label, origin_url } = row;
    assert.deepEqual(
      { state, tier, label, origin_url },
      {
        ...{ state: 'needs_sign_in', tier: 0, label: HOST, origin_url: site },
      },
    );
    const told = x.p.read((r) =>
      r.prepare("SELECT payload FROM events WHERE type = 'connection.changed'").all([]),
    );
    assert.deepEqual(
      told.map((e) => JSON.parse(String(e['payload'])) as unknown),
      [{ accountId: account, rev: 1 }],
    );
    // The owner signs in on the page and says that this is their account: the site shows no name to go by.
    x.connections.onSignedIn = (id) => {
      x.p.tx((t) => t.prepare("UPDATE accounts SET state = 'ok' WHERE id = ?").run([id]));
    };
    const { tab } = said(c) as { tab: string };
    assert.equal(await x.browser.challenges.look(tab, { asked: true }), true);
    assert.deepEqual(said(await x.goOn(w, c, 'answer')), { ok: true, how: 'owner', tab });
    assert.match(outlineOf(await x.b(w, 'open', { url: `${site}/`, account, tab })), /Prices/);
    await x.b(w, 'close', { tab });

    // Now somebody is signed in, so to name it to another bot is not enough, and a list that the owner signed wins.
    const elsewhere = x.p.thread();
    x.p.say(elsewhere, `And you, look at ${site} too`);
    const other = await x.p.atWork({ thread: elsewhere, bot: 'second' });
    refusedWith(await signIn(other, { site }), 'policy_blocked', /may not use/);
    await other.end();
    x.p.item('thing_setting', `browser.account.${account}`, []);
    refusedWith(await x.b(w, 'open', { url: `${site}/`, account }), 'policy_blocked', /may not use/);
    assert.equal(rows().length, 1);
    await w.end();
  });

  test('signin.by_site: a login that is kept names its site, for a run that comes from the owner', async () => {
    const site = 'https://blog.example.org';
    const keep = (bots: unknown): void =>
      x.p.tx((t) => {
        t.prepare('DELETE FROM vault_items').run([]);
        t.prepare(
          `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state, origin,
             created_at, updated_at)
           VALUES ('itm_1', ?, 'login', 'Blog', ?, ?, '{}', '{}', 1, 'ask', 'in_force', 'owner', 0, 0)`,
        ).run([
          SPACE,
          JSON.stringify([{ kind: 'site', origin: 'https://www.blog.example.org' }]),
          JSON.stringify(bots),
        ]);
      });
    const ensure = async (runOf: Record<string, string> = {}): Promise<string | null> => {
      const w = await x.p.atWork(runOf);
      const id = x.browser.ensureSite(SPACE, site, { runId: w.run.id });
      await w.end();
      return id;
    };
    assert.equal(await ensure(), null);
    keep(['second']);
    assert.equal(await ensure(), null, 'the login is for another bot');
    keep('space');
    assert.equal(await ensure({ source: 'automation' }), null, 'nobody asked for this run');
    const id = await ensure();
    assert.match(id ?? '', /^acc_/);
    assert.equal(await ensure(), id);
    const w = await x.p.atWork();
    assert.throws(() => x.browser.ensureSite('other', site, { runId: w.run.id }), /another space/);
    await w.end();
  });

  test('an address of a stranger is not opened as the owner without a word', async () => {
    who = 'Alex@example.com';
    const account = x.site('club', HOST);
    const w = await x.p.atWork();
    const c = await x.b(w, 'open', { url: `https://${HOST}/leave?confirm=1`, account });
    assert.equal(c.wait?.needs, 'approval', words(c));
    assert.equal(x.web.hits(`${HOST}/leave`), 0);
    await w.end();
  });
});
