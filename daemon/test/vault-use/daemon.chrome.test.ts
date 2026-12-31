import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wayOf } from '../../src/vault/use/rows.ts';
import { cardComes, cards } from '../support/browser-turns.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { NAME, PASSWORD, reads, says, signsIn, useLab } from '../support/vault-use-lab.ts';

const LOGIN = `<title>Login</title><form method=post action="/session">
  <label>Mail <input name=mail type=email autocomplete=username></label>
  <label>Password <input name=pass type=password autocomplete=current-password></label><button>Sign in</button></form>`;

test(
  'daemon.vault_use: one yes signs in at a real page with the kept login, and nobody else ever has it',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    let isThere = false;
    const sent: string[] = [];
    web.set('/', () => ({ body: isThere ? '<title>Club</title><h1>Your orders</h1>' : LOGIN }));
    web.set('/session', (_n, r) => {
      sent.push(r.body);
      isThere = true;
      return { body: '<h1>Hello</h1>' };
    });
    // Afterwards a tool shows the bot a page that repeats the password. In the words of its own call it would be gone before.
    const shows = (): string => `Your password is ${PASSWORD}.`;
    const lab = await useLab(t, [signsIn(), reads(), says('Done.')], { web, shows });
    const { d } = lab;
    const item = await lab.keep();
    const asked = await d.ask(await d.thread(), 'Sign in to the shop please.');
    assert.equal(asked, 'needs_owner', lab.heard().slice(-800));
    assert.equal(sent.length, 0, 'nothing is typed before the yes');
    const { vault } = lab.card();
    assert.deepEqual(vault?.fields, ['user', 'password']);

    await lab.allow();
    const run = String(d.rows('SELECT id FROM runs ORDER BY rowid')[0]?.['id']);
    // The site shows no name, so the owner looks at the page and says that it is them.
    // A Chrome is started only now.
    await cardComes(d, 'sign_in', () => JSON.stringify([sent.length, lab.uses(), lab.heard().slice(-400)]));
    assert.equal(sent.length, 1, `the vault has typed it: ${d.lines.slice(-12).join('')}`);
    const card = String(cards(d, 'sign_in')[0]?.['id']);
    await d.phone.change('POST', `/cards/${card}/answer`, { answer: { action: 'done' } });
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    d.script.check();
    // Nobody has touched the page, so their word is about this very login.
    const [account] = d.rows("SELECT config FROM accounts WHERE kind = 'site'");
    assert.equal(wayOf(account?.['config'])?.item, item);

    const forms = sent.map((body) => new URLSearchParams(body));
    assert.deepEqual(
      forms.map((f) => [f.get('mail'), f.get('pass')]),
      [[NAME, PASSWORD]],
    );
    assert.match(lab.heard(), /Your password is \[vault: Shop\]\./);

    // scan.recorded_run: not in what the model was told, not in the log, and in no file or row, however it is written.
    const seen = new Map([
      ['a request', d.script.seen.map((s) => JSON.stringify(s)).join('')],
      ['the log', d.lines.join('')],
    ]);
    const rows = withTables(d.root, ({ tables, indexed }) => [
      ...finds(PASSWORD, tables),
      ...indexed(PASSWORD),
    ]);
    assert.deepEqual([...finds(PASSWORD, seen), ...finds(PASSWORD, filesIn(d.root)), ...rows], []);
    await d.stop();
    assert.deepEqual(finds(PASSWORD, filesIn(d.root)), [], 'when all has ended');
  },
);

test(
  'daemon.vault_switched: who takes another account in the page itself does not confirm the login of the vault with "Done"',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    let who = '';
    const switches = "fetch('/switch', { method: 'POST' }).then(() => (document.title = 'Sam'))";
    web.set('/', () => ({
      body:
        who === ''
          ? LOGIN
          : `<title>${who}</title><h1>Your orders</h1><button id=other onclick="${switches}">Not you?</button>`,
    }));
    web.set('/session', () => {
      who = 'Robin';
      return { body: '<h1>Hello</h1>' };
    });
    web.set('/switch', () => {
      who = 'Sam';
      return { body: '' };
    });
    const lab = await useLab(t, [signsIn(), says('Done.')], { web });
    const { d } = lab;
    await lab.keep();
    assert.equal(await d.ask(await d.thread(), 'Sign in to the shop please.'), 'needs_owner');
    await lab.allow();
    await cardComes(d, 'sign_in', () => JSON.stringify([who, lab.heard().slice(-400)]));
    assert.equal(who, 'Robin', `the vault has typed it: ${d.lines.slice(-12).join('')}`);
    const config = (): { kept?: unknown; tried?: unknown } => {
      const [row] = d.rows("SELECT config FROM accounts WHERE kind = 'site'");
      return JSON.parse(String(row?.['config'])) as { kept?: unknown; tried?: unknown };
    };
    assert.notEqual(config().tried, undefined, 'it waits for the word of the owner');

    const [tab] = d.host.port('signInBrowser').tabs.all;
    const page = tab?.page?.page ?? assert.fail('no page');
    const at = page.url();
    await page.click('#other');
    await page.waitForFunction("document.title === 'Sam'");
    assert.deepEqual([who, page.url()], ['Sam', at], 'the same page, and somebody else');
    const run = String(d.rows('SELECT id FROM runs ORDER BY rowid')[0]?.['id']);
    const card = String(cards(d, 'sign_in')[0]?.['id']);
    await d.phone.change('POST', `/cards/${card}/answer`, { answer: { action: 'done' } });
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    assert.deepEqual([config().kept, config().tried], [undefined, undefined]);
  },
);
