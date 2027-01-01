import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type {
  AccountAnswer,
  FillAnswer,
  JsonObject,
  SignInAnswer,
  StageAnswer,
  StageFieldAnswer,
  VaultEnvelope,
  VaultItemsAnswer,
  VaultWrap,
} from '@xinu/proto';
import { SITE } from '../../src/connections/sites.ts';
import { VAULT_KEEP } from '../../src/vault/keep.ts';
import { wayOf } from '../../src/vault/use/rows.ts';
import { openSites, testChrome } from '../support/browser-lab.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/scripted-client.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const SHOP = 'https://shop.example.com';
const NAME = 'canary-robin@example.com';
const PASSWORD = 'canary-7312-Quill&x';
/** So long the app asks for the page (`Workspace.openSite`). */
const PATIENCE_MS = 100_000;
const LOGIN = `<title>Login</title><form method=post action="/session">
  <label>Mail <input name=mail type=email autocomplete=username></label>
  <label>Password <input name=pass type=password autocomplete=current-password></label><button>Sign in</button></form>`;

/** Each request has the fields that the apps send, and no others: `Workspace.openSite`, `SiteSignInFlow` and `ConnectionFlow`. */
test(
  'from_connections: the owner signs in with no bot in it, keeps the login, and says whose account it is',
  { skip: noChrome },
  async (t) => {
    openSites(t);
    VAULT_KEEP.open = true;
    t.after(() => {
      VAULT_KEEP.open = false;
    });
    const web = await startFixtureWeb(t);
    let isThere = false;
    let slow: Promise<void> | null = null;
    const sent: (string | null)[] = [];
    // It shows nobody's name.
    web.set('/', async () => {
      await slow;
      return { body: isThere ? '<title>Club</title><h1>Your orders</h1>' : LOGIN };
    });
    web.set('/session', (_n, r) => {
      sent.push(new URLSearchParams(r.body).get('pass'));
      isThere = true;
      return { body: '<title>Club</title><h1>Hello</h1>' };
    });
    const d = await wholeDaemon(t, [], { web, browser: testChrome(web) });
    assert.equal(await d.host.need('credentials'), 'ready');
    const { phone } = d;
    // What the phone hears names no reason, so a failed test shows why no page opened.
    const browser = d.host.port('signInBrowser');
    const whys: unknown[] = [];
    const openDoor = browser.openDoor.bind(browser);
    t.mock.method(browser, 'openDoor', (id: string, space: string) =>
      openDoor(id, space).catch((e: unknown) => {
        whys.push(e);
        throw e;
      }),
    );
    const change = async <T>(method: string, path: string, body: JsonObject = {}): Promise<T> =>
      (await phone.change(method, path, body)) as unknown as T;
    const { accounts } = await change<AccountAnswer>('POST', '/accounts', {
      ...{ service: SITE, space: 'personal', label: 'Mine', definition: { address: SHOP } },
    });
    const account = accounts[0]?.id ?? assert.fail('nothing was made');
    /** One tap. A Chrome that has to start takes longer than one request lasts, so the app asks again with the same id. */
    const tap = () => {
      const body = { clientOpId: randomUUID(), mode: 'sign_in' };
      return async (): Promise<SignInAnswer> => {
        const end = performance.now() + PATIENCE_MS;
        for (;;) {
          try {
            return (await phone.call('POST', `/accounts/${account}/reauth`, body)) as unknown as SignInAnswer;
          } catch (e) {
            const isSilent = e instanceof Error && e.message.startsWith('no answer');
            if (!isSilent || performance.now() > end)
              throw e instanceof Error ? Object.assign(e, { whys, log: d.lines.slice(-12) }) : e;
          }
        }
      };
    };
    const tabs = (): number => d.host.port('signInBrowser').tabs.all.length;
    const stands = () => {
      const [row] = d.rows('SELECT state, binding, config FROM accounts WHERE id = ?', account);
      const binding = Number(row?.['binding']);
      return { state: row?.['state'], binding, way: wayOf(row?.['config']) };
    };
    const onPage = async (once = tap()) => {
      const { status, card, site } = await once();
      assert.equal(status, 'on_page');
      return { card: card ?? assert.fail('no card'), site: site ?? assert.fail('no page') };
    };
    /** The fields, one signature, and then the owner's word on the card. */
    const signsIn = async (card: string, password: string, same?: boolean): Promise<void> => {
      const a = await change<StageAnswer>('POST', `/accounts/${account}/stage`, { card, from: 'sheet' });
      assert.deepEqual([a.address, a.fields, a.canKeep], [`${SHOP}/`, ['username', 'password'], true]);
      let token = '';
      for (const field of a.fields) {
        const value = field === 'username' ? NAME : password;
        const path = `/secrets/stage/${a.stageId}/${field}`;
        token = (await change<StageFieldAnswer>('POST', path, { value })).token ?? token;
      }
      const { address, attempt } = a;
      const signed = phone.own({ kind: 'site_fill', account, address, attempt, token, keep: true });
      const body = { clientOpId: randomUUID(), authority: signed as unknown as JsonObject };
      const fill = async (): Promise<FillAnswer> =>
        (await phone.call('POST', `/accounts/${account}/fill`, body)) as unknown as FillAnswer;
      assert.equal((await fill()).why, 'to_confirm', 'the site shows no name');
      await change('POST', `/cards/${card}/answer`, {
        answer: { action: 'done', ...(same === undefined ? {} : { same }) },
      });
      await until(() => stands().state === 'ok', 'the sign-in is noted');
      await until(() => d.mac.stage.stages.size === 0, 'the helper forgets the login');
      const later = await fill();
      assert.deepEqual([later.ok, later.kept], [true, true], 'the same request hears how it ended');
      await until(() => tabs() === 0, 'its page is closed');
    };

    // Without a talk nobody could say that they are done, so no page opens.
    await assert.rejects(tap()(), { code: 'conflict' });
    assert.equal(tabs(), 0);
    await d.thread();

    // The page takes long, and the app asks once more meanwhile.
    const go = Promise.withResolvers<void>();
    slow = go.promise;
    const before = web.asked.length;
    const once = tap();
    const first = once();
    await until(() => web.asked.length > before, 'the page is asked for');
    const again = once();
    let isAnswered = false;
    const settled = again.then(
      () => (isAnswered = true),
      () => (isAnswered = true),
    );
    // A request that is made and answered after it: by then the repeat would have had its answer, if it did not wait.
    await phone.call('GET', '/accounts');
    assert.equal(isAnswered, false, 'the repeat waits for the page');
    go.resolve();
    slow = null;
    await settled;
    assert.deepEqual(await again, await first, 'one page for both');

    const one = await onPage();
    assert.deepEqual([one.card, tabs()], [(await first).card, 1], 'and for a second tap');
    assert.deepEqual([one.site.label, one.site.address, one.site.asksSame], ['Mine', SHOP, undefined]);
    await signsIn(one.card, PASSWORD);
    assert.deepEqual(await once(), { status: 'connected' }, 'the first request, asked once more');

    const { items } = (await phone.call('GET', '/vault/items')) as unknown as VaultItemsAnswer;
    assert.deepEqual(
      items.map(({ title, kind, choice }) => [title, kind, choice]),
      [['Mine', 'login', 'ask']],
    );
    const passwords = (): unknown[] =>
      d
        .rows('SELECT envelope, host_wrap FROM vault_versions ORDER BY version')
        .map(
          (v) =>
            d.mac.vault.read(
              JSON.parse(String(v['envelope'])) as VaultEnvelope,
              JSON.parse(String(v['host_wrap'])) as VaultWrap,
            )['password'],
        );
    assert.deepEqual(passwords(), [PASSWORD]);
    const was = stands();
    assert.deepEqual([was.way?.item, was.way?.version], [items[0]?.id, 1]);

    // Later the site has forgotten them. It is the same account, with another password.
    const forgets = (): void => {
      isThere = false;
      d.store.tx((x) => {
        d.host.port('siteConnections').reportFailure(x, account, 'expired');
      });
    };
    forgets();
    const two = await onPage();
    assert.equal(two.site.asksSame, true);
    await signsIn(two.card, `${PASSWORD}-new`, true);
    const now = stands();
    assert.equal(now.binding, was.binding, 'whatever was allowed to it stays');
    assert.deepEqual([now.way?.item, now.way?.version], [items[0]?.id, 2]);
    assert.deepEqual(passwords(), [PASSWORD, `${PASSWORD}-new`]);
    assert.deepEqual(sent, [PASSWORD, `${PASSWORD}-new`]);

    // The owner signs in by hand, and says that it is another account.
    forgets();
    const three = await onPage();
    isThere = true;
    await change('POST', `/cards/${three.card}/answer`, { answer: { action: 'done', same: false } });
    await until(() => stands().state === 'ok', 'the sign-in is noted');
    assert.equal(stands().binding, was.binding + 1);
    assert.equal(stands().way, null, 'the login that is kept is of the person before');
    await until(() => tabs() === 0, 'its page is closed');

    assert.deepEqual(d.script.seen, [], 'no model had a part in it');
    const places = [
      ...finds(PASSWORD, filesIn(d.root)),
      ...withTables(d.root, ({ tables, indexed }) => [...finds(PASSWORD, tables), ...indexed(PASSWORD)]),
      ...finds(PASSWORD, new Map([['the log', d.lines.join('')]])),
    ];
    assert.deepEqual(places, [], 'in no file, no row and no line');
  },
);
