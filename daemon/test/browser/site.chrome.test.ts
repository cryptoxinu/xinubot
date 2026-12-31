import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { SiteChoice } from '../../src/browser/new-site.ts';
import { setAutomationGate } from '../../src/engine/registry.ts';
import { LeaseLost } from '../../src/engine/types.ts';
import { type BrowserLab, SPACE, browserLab, factsOf, outlineOf, refIn } from '../support/browser-lab.ts';
import { Ends, noChrome } from '../support/chrome-lab.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import { type AtWork, until } from '../support/engine-start.ts';
import { page } from '../support/fixture-web.ts';

const HOST = 'shop.example.org';

/** The account that a run signs in with, when nobody has to be asked. */
const chosen = (c: SiteChoice): string | null => (c !== null && 'account' in c ? c.account : null);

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
    // This lab has no automations, so nothing says what their runs may do. Only the browser's own rule is asked here.
    x = await browserLab(ends, { wire: () => setAutomationGate(() => null) });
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
    assert.deepEqual([c.labels?.private, c.labels?.privateSources], [true, [account]]);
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
    const stateOf = (id: string) =>
      x.p.read((r) => r.prepare('SELECT state FROM accounts WHERE id = ?').get([id]))?.['state'];
    const refuse = async (code: string, why: RegExp, given = account): Promise<void> => {
      x.browser.sites.forget();
      // As it was before somebody else was seen there.
      x.p.tx((t) => t.prepare("UPDATE accounts SET state = 'ok' WHERE id = ?").run([given]));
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
    assert.equal(stateOf(account), 'needs_sign_in');
    await refuse('needs_sign_in', /somebody else/);
    assert.equal(stateOf(account), 'needs_sign_in');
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
    assert.equal(await x.browser.challenges.look(tab, { asked: 'owner' }), false, 'nobody is signed in yet');
    who = 'Alex@example.com';
    assert.equal(await x.browser.challenges.look(tab, { asked: 'owner' }), true);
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
    const { state, label, origin_url } = row;
    assert.deepEqual(
      { state, label, origin_url },
      {
        ...{ state: 'needs_sign_in', label: HOST, origin_url: site },
      },
    );
    const told = x.p.read((r) =>
      r.prepare("SELECT payload FROM events WHERE type = 'connection.changed'").all([]),
    );
    assert.deepEqual(
      told
        .map((e) => JSON.parse(String(e['payload'])) as { accountId: string })
        .filter((e) => e.accountId === account),
      // Made by naming it, and once more when its page opens: nobody counts as signed in there from then on.
      [1, 2].map((rev) => ({ accountId: account, rev })),
    );
    // The owner signs in on the page and says that this is their account: the site shows no name to go by.
    const { tab } = said(c) as { tab: string };
    assert.equal(await x.browser.challenges.look(tab, { asked: 'owner' }), true);
    assert.deepEqual(said(await x.goOn(w, c, 'answer')), { ok: true, how: 'owner', tab });
    assert.match(outlineOf(await x.b(w, 'open', { url: `${site}/`, account, tab })), /Prices/);
    await x.b(w, 'close', { tab });

    // Somebody is signed in for the first bot. Another one to which it is named hears nothing of that and gets one of its own.
    const elsewhere = x.p.thread();
    x.p.say(elsewhere, `And you, look at ${site} too`);
    const other = await x.p.atWork({ thread: elsewhere, bot: 'second' });
    const own = await signIn(other, { site });
    assert.equal(own.wait?.needs, 'sign_in', words(own));
    assert.doesNotMatch(words(own), new RegExp(account));
    await other.end();
    const [, theirs, ...rest] = rows();
    assert.ok(theirs !== undefined && rest.length === 0);
    assert.deepEqual([theirs['state'], theirs['label']], ['needs_sign_in', HOST]);
    assert.equal(rows()[0]?.['state'], 'ok', 'the first one stays signed in');
    // A list that the owner signed wins.
    x.p.item('thing_setting', `browser.account.${account}`, []);
    refusedWith(await x.b(w, 'open', { url: `${site}/`, account }), 'policy_blocked', /may not use/);
    assert.equal(rows().length, 2);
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
      const id = chosen(x.browser.chooseSite(SPACE, site, { runId: w.run.id }));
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
    assert.throws(() => x.browser.chooseSite('other', site, { runId: w.run.id }), /another space/);
    await w.end();
  });

  test('site.link: a link that does something is not followed as the owner without a word, and a plain one is', async () => {
    who = 'Alex@example.com';
    x.web.set(`${HOST}/news`, {
      body: `<title>News</title><a href="/photos">Photos</a><a href="/friends/accept/7">See the photos</a>
        <a href="/list?leave=1">The list</a><a href="/#/account/delete">Old things</a><a href="/i/8fK2x9Qa">A present</a>
        <a href="/list?page=2" rel=next>Page 2</a><ul role=menu><li role=none><a role=menuitem href="/photos">All photos</a></li></ul>
        <div role=tablist><a role=tab href="/list?sort=new">Newest</a></div>`,
    });
    x.web.set(`${HOST}/photos`, { body: page('Photos', 'Of the tents') });
    const account = x.site('club', HOST);
    const thread = x.p.thread();
    x.p.say(thread, `Look at https://${HOST}/list?leave=1 for me`);
    const w = await x.p.atWork({ thread });
    const c = await x.b(w, 'open', { url: `https://${HOST}/leave?confirm=1`, account });
    assert.equal(c.wait?.needs, 'approval', words(c));
    assert.equal(x.web.hits(`${HOST}/leave`), 0);
    await x.answer(w, c, 'deny');

    // It was reached by a plain link of the site, and what a stranger wrote there is a link too.
    x.web.set(`${HOST}/`, { body: '<title>Club</title><a href="/news">News</a>' });
    const start = await x.open(w, url, { account });
    const news = async () => {
      const { facts, outline } = await x.open(w, url, { account, tab: start.facts.tab });
      const n = await x.act(w, facts, { kind: 'click', ref: refIn(outline, 'link', 'News') });
      assert.equal(said(n)['outcome'], 'navigated', words(n));
      return { facts: factsOf(n), outline: outlineOf(n) };
    };
    for (const name of ['See the photos', 'Old things', 'A present'])
      for (const kind of ['click', 'key']) {
        const { facts, outline } = await news();
        const ref = refIn(outline, 'link', name);
        const pressed = await x.act(w, facts, kind === 'key' ? { kind, key: 'Enter', ref } : { kind, ref });
        assert.equal(pressed.wait?.needs, 'approval', `${kind} ${name}: ${words(pressed)}`);
        assert.match(
          JSON.stringify(x.p.card(x.actionOf(pressed).id).body),
          /accept\/7|account\/delete|i\/8fK2x9Qa/,
        );
        await x.answer(w, pressed, 'deny');
      }
    assert.equal(x.web.hits(`${HOST}/friends/accept/7`), 0);
    // The owner gave this very address, and that one only shows something.
    for (const [name, path, role] of [
      ['The list', '/list', 'link'],
      ['Photos', '/photos', 'link'],
      ['Page 2', '/list', 'link'],
      ['All photos', '/photos', 'menuitem'],
      ['Newest', '/list', 'tab'],
    ] as const) {
      const before = x.web.hits(`${HOST}${path}`);
      const { facts, outline } = await news();
      const c2 = await x.act(w, facts, { kind: 'click', ref: refIn(outline, role, name) });
      assert.equal(c2.wait, undefined, words(c2));
      assert.equal(x.web.hits(`${HOST}${path}`), before + 1, `${name}: ${words(c2)}`);
    }
    // In a public tab the same link is only a link.
    await x.b(w, 'close', { tab: start.facts.tab });
    const open = await x.open(w, `https://${HOST}/news`);
    const free = await x.act(w, open.facts, {
      kind: 'click',
      ref: refIn(open.outline, 'link', 'See the photos'),
    });
    assert.equal(free.wait, undefined, words(free));
    await w.end();
  });

  test('act.unknown: a link that the owner allowed is pressed once, and without an answer it is not told as done', async () => {
    who = 'Alex@example.com';
    const busy = 'const e=performance.now()+17000;while(performance.now()<e);';
    const sends = "event.preventDefault();fetch('/took',{method:'POST',keepalive:true});";
    x.web.set(`${HOST}/`, {
      body: `<title>Club</title><a href="/friends/accept/7" onclick="${sends}setTimeout(()=>{${busy}},50)">See the photos</a>`,
    });
    x.web.set(`${HOST}/took`, { body: 'ok' });
    const w = await x.p.atWork();
    const { facts, outline } = await x.open(w, url, { account: x.site('club', HOST) });
    const c = await x.act(w, facts, { kind: 'click', ref: refIn(outline, 'link', 'See the photos') });
    assert.equal(c.wait?.needs, 'approval', words(c));
    await x.answer(w, c).then(
      (r) => assert.equal(r.isError, true, words(r)),
      (e: unknown) => assert.ok(e instanceof LeaseLost, String(e)),
    );
    assert.deepEqual([x.web.hits(`${HOST}/took`), x.actionOf(c).state], [1, 'unconfirmed']);
    assert.equal((await w.end()).state, 'outcome_unknown');
    await x.browser.running.close();
  });

  test('site.session: typing, searching, reading five results, paging and filtering as the owner asked, asks nothing', async () => {
    who = 'Alex@example.com';
    const nav = `<nav><button aria-haspopup=true aria-expanded=false>Account</button><a href="/orders">My orders</a></nav>`;
    const list = (
      n: number,
    ): string => `<title>Results</title>${nav}<form role=search action="/find"><input name=q aria-label="Company code">
      <label><input type=checkbox name=new> Only new</label><button>Search</button></form>
      ${[1, 2, 3, 4, 5].map((i) => `<h2><a href="/tents/${n}${i}/light-tent-for-two-${i}?ref=list">Tent ${n}${i}</a></h2>`).join('')}
      <a href="/find?q=tent&sort=price&order=asc">Cheapest first</a><div role=tablist><button role=tab aria-selected=false>Reviews</button></div>
      <button aria-expanded=false>Details</button><nav aria-label=Pagination><a rel=next href="/find?q=tent&page=${n + 1}">Next</a></nav>`;
    const visited: string[] = [];
    x.web.set(`${HOST}/`, { body: list(0) });
    x.web.set(`${HOST}/find`, () => ({ body: list(1) }));
    for (const n of [0, 1])
      for (const i of [1, 2, 3, 4, 5])
        x.web.set(`${HOST}/tents/${n}${i}/light-tent-for-two-${i}`, {
          body: page(`Tent ${n}${i}`, 'It weighs 2 kg'),
        });
    const account = x.site('club', HOST);
    const thread = x.p.thread();
    x.p.say(thread, `Look for a light tent on https://${HOST}/ and compare five of them`);
    const w = await x.p.atWork({ thread });
    let at = await x.open(w, url, { account });
    const asked: string[] = [];
    const act = async (role: string, name: string) => {
      const r = await x.act(w, at.facts, { kind: 'click', ref: refIn(at.outline, role, name) });
      if (r.wait !== undefined) asked.push(name);
      assert.notEqual(r.isError, true, `${name}: ${words(r)}`);
      visited.push(name);
      if (said(r)['snapshotId'] !== undefined) at = { ...at, facts: factsOf(r), outline: outlineOf(r) };
      else at = await look();
    };
    const look = async () => {
      const r = await x.b(w, 'snapshot', { tab: at.facts.tab });
      return { ...at, facts: factsOf(r), outline: outlineOf(r) };
    };
    // The words are the owner's own, so typing them beside what is private needs no second yes (R-540).
    const type = async (text: string) => {
      const ref = refIn(at.outline, 'textbox', 'Company code');
      const r = await x.act(w, at.facts, { kind: 'type', ref, text });
      if (r.wait !== undefined) asked.push(text);
      assert.notEqual(r.isError, true, `${text}: ${words(r)}`);
      visited.push(text);
      at = await look();
    };
    await type('light tent');
    await act('checkbox', 'Only new');
    await act('button', 'Search');
    for (const i of [1, 2, 3, 4, 5]) {
      await act('link', `Tent 1${i}`);
      assert.match(at.outline, /2 kg/);
      at = await x.open(w, `https://${HOST}/`, { account, tab: at.facts.tab });
      await type(`tent ${i}`);
      await act('button', 'Search');
    }
    for (const [role, name] of [
      ['link', 'Next'],
      ['link', 'Cheapest first'],
      ['tab', 'Reviews'],
      ['button', 'Details'],
      ['button', 'Account'],
    ] as const)
      await act(role, name);
    assert.deepEqual(asked, []);
    assert.ok(visited.length >= 23, String(visited.length));
    await w.end();
  });

  test('site.choice: a tick on a signed-in site can be saved at once, so it asks', async () => {
    who = 'Alex@example.com';
    x.web.set(`${HOST}/`, {
      body: `<title>Privacy</title><form method=post><input type=checkbox aria-label="Show my address to everyone" onchange="fetch('/saved',{method:'POST'})"></form>
        <form role=search action="/find"><input aria-label=What><input type=checkbox aria-label="Only new"></form>`,
    });
    const account = x.site('club', HOST);
    const w = await x.p.atWork();
    const { facts, outline } = await x.open(w, url, { account });
    const tick = (name: string) => x.act(w, facts, { kind: 'click', ref: refIn(outline, 'checkbox', name) });
    const saves = await tick('Show my address to everyone');
    assert.equal(saves.wait?.needs, 'approval', words(saves));
    await x.answer(w, saves, 'deny');
    assert.equal(x.web.hits(`${HOST}/saved`), 0);
    const inSearch = await tick('Only new');
    assert.equal(inSearch.wait, undefined, words(inSearch));
    await w.end();
  });

  /** A run that began by itself. The engine has no gate for automations here, so it is one from its start on. */
  const automated = async (thread: string): Promise<AtWork> => {
    const w = await x.p.atWork({ thread, source: 'automation' });
    x.p.tx((t) => t.prepare("UPDATE runs SET automation = 'daily' WHERE id = ?").run([w.run.id]));
    return w;
  };
  /** A site that has no place for a name, where the owner has signed in for the bot that he named it to. */
  const named = async (): Promise<{ thread: string; account: string; w: AtWork; tab: string }> => {
    const thread = x.p.thread();
    x.p.say(thread, `Compare https://${HOST}/prices with others, I sign in there myself`);
    const w = await x.p.atWork({ thread });
    x.web.set(`${HOST}/`, {
      body: '<title>Club</title><form><input type=email aria-label=Mail><button>Sign in</button></form>',
    });
    const c = await x.call(w, 'sign_in', { op: 'sign_in', site: `https://${HOST}` });
    assert.equal(c.wait?.needs, 'sign_in', words(c));
    const { tab } = said(c) as { tab: string };
    const account = String(
      x.p.read((r) => r.prepare("SELECT id FROM accounts WHERE kind = 'site'").get([]))?.['id'],
    );
    // Rule 32: "Done" is looked at on the page, and there somebody is still asked to sign in.
    assert.equal(
      await x.browser.challenges.look(tab, { asked: 'owner' }),
      false,
      'a form with a mail address',
    );
    x.web.set(`${HOST}/`, { body: '<title>Club</title><form><input type=password></form>' });
    await x.browser.tabs.get(tab).page?.page.reload();
    assert.equal(await x.browser.challenges.look(tab, { asked: 'owner' }), false, 'a field for a password');
    assert.equal(x.connections.told.at(-1)?.startsWith('signed in'), false);
    for (const asks of [
      '<h1>Welcome</h1><a href="/login">Sign in</a>',
      '<form><input type=email aria-label=Mail><button>Next</button></form>',
    ]) {
      x.web.set(`${HOST}/`, { body: `<title>Club</title>${asks}` });
      await x.browser.tabs.get(tab).page?.page.reload();
      assert.equal(await x.browser.challenges.look(tab, { asked: 'owner' }), false, asks);
    }
    x.web.set(`${HOST}/`, { body: '<title>Club</title><h1>Your prices</h1><a href="/prices">Prices</a>' });
    await x.browser.tabs.get(tab).page?.page.reload();
    assert.equal(await x.browser.challenges.look(tab, { asked: 'owner' }), true);
    assert.deepEqual(said(await x.goOn(w, c, 'answer')), { ok: true, how: 'owner', tab });
    await x.b(w, 'close', { tab });
    return { thread, account, w, tab };
  };

  test('signin.done_is_checked: "Done" counts when the page asks no more, and then no second card comes', async () => {
    x.connections.told.push('begin');
    const { account, w } = await named();
    const again = await x.call(w, 'sign_in', { op: 'sign_in', account });
    assert.equal(said(again)['how'], 'already_signed_in', words(again));
    await x.b(w, 'close', { tab: (said(again) as { tab: string }).tab });
    // The session is over: the site asks, so the next sign-in is a card for the owner.
    x.web.set(`${HOST}/prices`, { body: '<title>Prices</title><form><input type=password></form>' });
    const over = await x.b(w, 'open', { url: `https://${HOST}/prices`, account });
    refusedWith(over, 'needs_sign_in', /asks for a password/);
    const third = await x.call(w, 'sign_in', { op: 'sign_in', account });
    assert.equal(third.wait?.needs, 'sign_in', words(third));
    await w.end();
    x.web.set(`${HOST}/prices`, { body: page('Prices', 'Members pay 80 francs') });
  });

  test('signin.only_own_runs: the login serves what the owner began, and an automation asks once for a list', async () => {
    x.connections.told.push('begin');
    const { thread, account, w } = await named();
    const read = (of: AtWork) => x.b(of, 'open', { url, account });
    const mine = await read(w);
    assert.match(outlineOf(mine), /Your prices/);
    await w.end();
    const proposals = () => x.p.cards('proposal').filter((k) => k.state === 'open');
    const row = () =>
      x.p.read((r) => r.prepare('SELECT state, config FROM accounts WHERE id = ?').get([account]));

    const system = await x.p.atWork({ thread, source: 'system' });
    refusedWith(await read(system), 'policy_blocked', /may not use/);
    await system.end();
    assert.equal(proposals().length, 0);

    // One question for the site, whatever the automation tries and however often it runs.
    for (let i = 0; i < 2; i++) {
      const timed = await automated(thread);
      refusedWith(await read(timed), 'policy_blocked', /has not said yet/);
      refusedWith(
        await x.call(timed, 'sign_in', { op: 'sign_in', account }),
        'policy_blocked',
        /has not said yet/,
      );
      await timed.end();
    }
    const [card, ...more] = proposals();
    assert.ok(card !== undefined && more.length === 0);
    assert.match(JSON.stringify(card.body), new RegExp(HOST));
    x.p.item('thing_setting', `browser.account.${account}`, ['primary']);
    const allowed = await automated(thread);
    assert.match(outlineOf(await read(allowed)), /Your prices/);
    await allowed.end();
    x.p.item('thing_setting', `browser.account.${account}`, null);

    // Any program can write as a command line, and what a tap on a view says are the words of a program.
    const cli = x.p.device('shell', { kind: 'cli' });
    const typed = x.p.thread();
    x.p.say(typed, `Read https://${HOST}/ for me`, cli);
    const byProgram = await x.p.atWork({ thread: typed });
    refusedWith(await read(byProgram), 'policy_blocked', /a command line had a word/);
    assert.equal(x.browser.chooseSite(SPACE, 'https://forum.example.org', { runId: byProgram.run.id }), null);
    await byProgram.end();
    // Nor is a device that somebody let in, until the owner has called it theirs.
    const other = x.p.device('other', { kind: 'phone' });
    x.p.tx((t) =>
      t.prepare('UPDATE devices SET let_in_by = ? WHERE id = ?').run([x.p.phone.deviceId, other.deviceId]),
    );
    const heard = x.p.thread();
    x.p.say(heard, `Read https://${HOST}/ for me`, other);
    const byOther = await x.p.atWork({ thread: heard });
    refusedWith(await read(byOther), 'policy_blocked', /has not called theirs/);
    assert.equal(x.browser.chooseSite(SPACE, 'https://forum.example.org', { runId: byOther.run.id }), null);
    await byOther.end();
    const shown = x.p.thread();
    x.p.say(shown, `Use https://${HOST}/`);
    await (await x.p.atWork({ thread: shown })).end();
    x.p.tx((t) =>
      t.acceptViewTap({
        ...{ deviceId: x.p.phone.deviceId, clientOpId: 'tap1', threadId: shown, untrusted: true },
        block: {
          ...{ type: 'view_action', view: 'vw_01JZ0000000000000000000009', rev: 1, action: 'send' },
          ...{ label: 'Prices', device: x.p.phone.deviceId, ask: 'Read the prices', about: '', values: {} },
        },
      }),
    );
    const tapped = await x.p.atWork({ thread: shown });
    refusedWith(await read(tapped), 'policy_blocked', /may not use/);
    await tapped.end();

    // A bot that was only given a task gets no place on the list.
    x.p.tx((t) => t.prepare("UPDATE accounts SET state = 'needs_sign_in' WHERE id = ?").run([account]));
    const from = await x.p.atWork({ thread });
    const given = await x.p.atWork({
      ...{ bot: 'second', thread: x.p.thread('work', 'second') },
      ...{ parent_id: from.run.id, root_id: from.run.id },
    });
    assert.equal(x.browser.chooseSite(SPACE, `https://${HOST}`, { runId: given.run.id }), null);
    refusedWith(await read(given), 'policy_blocked', /may not use/);
    await given.end();
    await from.end();
    assert.deepEqual((JSON.parse(String(row()?.['config'])) as { namedTo: string[] }).namedTo, ['primary']);

    // The owner's "no", in whatever talk, ends it; and it is no reason to connect the site anew.
    x.p.tx((t) => t.prepare("UPDATE accounts SET state = 'ok' WHERE id = ?").run([account]));
    x.p.say(x.p.thread(), `Find me a non-stop flight on https://${HOST}`);
    x.p.say(x.p.thread(), `Use blog.example.org instead of https://${HOST}`);
    const quiet = await x.p.atWork({ thread });
    assert.match(outlineOf(await read(quiet)), /Your prices/, 'a doubt ends no login');
    await quiet.end();
    x.p.say(x.p.thread(), `Never go to https://${HOST} again`);
    await until('the connection has ended', () => row()?.['state'] === 'needs_sign_in');
    assert.deepEqual((JSON.parse(String(row()?.['config'])) as { namedTo: string[] }).namedTo, []);
    const told = () =>
      x.p.read((r) =>
        r
          .prepare("SELECT blocks FROM messages WHERE role = 'system' AND blocks LIKE '%login there%'")
          .all([]),
      );
    assert.equal(told().length, 1);
    assert.match(String(told()[0]?.['blocks']), /You said no to .* write “Use .*” and sign in once/);
    const after = await x.p.atWork({ thread });
    refusedWith(await read(after), 'policy_blocked', /may not use/);
    assert.equal(x.browser.chooseSite(SPACE, `https://${HOST}`, { runId: after.run.id }), null);
    refusedWith(await read(after), 'policy_blocked', /may not use/);
    await after.end();
    // When they take it back it is the same account, and they sign in once.
    const back = x.p.thread();
    x.p.say(back, `Use https://${HOST} again`);
    const again = await x.p.atWork({ thread: back });
    assert.equal(chosen(x.browser.chooseSite(SPACE, `https://${HOST}`, { runId: again.run.id })), account);
    refusedWith(await read(again), 'needs_sign_in', /nobody is signed in/);
    await again.end();
  });

  test('signin.by_site: a talk in which the owner forbids a site connects none, nor does a run of its own', async () => {
    const rows = () => x.p.read((r) => r.prepare("SELECT id FROM accounts WHERE kind = 'site'").all([]));
    const site = 'https://forum.example.org';
    const ensure = async (text: string, source?: 'automation' | 'system'): Promise<string | null> => {
      const thread = x.p.thread();
      x.p.say(thread, text);
      const w = await (source === 'automation'
        ? automated(thread)
        : x.p.atWork({ thread, ...(source === undefined ? {} : { source }) }));
      const id = chosen(x.browser.chooseSite(SPACE, site, { runId: w.run.id }));
      await w.end();
      return id;
    };
    assert.equal(await ensure(`Use ${site}`, 'automation'), null);
    assert.equal(await ensure(`Use ${site}`, 'system'), null);
    assert.equal(await ensure(`Never go to ${site} again`), null);
    assert.equal(await ensure(`Use blog.example.org instead of ${site}`), null);
    assert.equal(rows().length, 0);
    assert.match((await ensure(`Now you may use ${site}`)) ?? '', /^acc_/);
  });
});
