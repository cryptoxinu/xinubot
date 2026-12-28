import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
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
import { dataDir } from '../../src/store/datadir.ts';
import { openSites, testChrome } from '../support/browser-lab.ts';
import { cards, says } from '../support/browser-turns.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const SHOP = 'https://shop.example.com';
const NAME = 'canary-robin@example.com';
const PASSWORD = 'canary-7312-Quill&x';
/** Long enough that no other number in a file holds it by chance. */
const CODE = '4815162342';
const LOGIN = `<title>Login</title><form method=post action="/session">
  <label>Mail <input name=mail type=email autocomplete=username></label>
  <label>Password <input name=pass type=password autocomplete=current-password></label><button>Sign in</button></form>`;
const ASKS = `<title>Code</title><form method=post action="/code">
  <label>Code <input name=otp inputmode=numeric autocomplete=one-time-code></label><button>Go on</button></form>`;

/** All that outlives this moment: every file of the data folder, the profile of Chrome too, and every row. */
const lies = (d: WholeDaemon, secret: string): string[] => [
  ...finds(secret, filesIn(d.root)),
  ...withTables(d.root, ({ tables, indexed }) => [...finds(secret, tables), ...indexed(secret)]),
];

/** The daemon with a Chrome and invented sites, and with the switch of the sites on. */
async function shop(t: TestContext, web: FixtureWeb, turns: Turn[], again?: WholeDaemon) {
  openSites(t);
  const d = await wholeDaemon(t, turns, {
    ...{ web, browser: testChrome(web) },
    ...(again === undefined
      ? {}
      : { again: { root: again.root, secrets: Object.fromEntries(again.mac.secrets), mac: again.mac } }),
  });
  // After a restart nobody asks for this part by name: the run that waited goes on when it goes on.
  if (again === undefined) assert.equal(await d.host.need('credentials'), 'ready');
  return d;
}
const ASKS_TO: Turn = {
  events: [{ tool_call: { name: 'sign_in', args: { op: 'sign_in', site: SHOP } } }, { stop: 'tool_calls' }],
};
/** The bot has asked, and the owner has the sheet of this card in front of them. */
async function sheet(d: WholeDaemon) {
  const { phone } = d;
  const asked = await d.ask(await d.thread(), `Sign in to ${SHOP} please.`);
  assert.equal(asked, 'needs_owner', textOf(d.script.seen.at(-1)).slice(-800));
  const card = String(cards(d, 'sign_in')[0]?.['id']);
  const account = String(d.rows("SELECT id FROM accounts WHERE kind = 'site'")[0]?.['id']);
  const change = async <T>(method: string, path: string, body: JsonObject = {}): Promise<T> =>
    (await phone.change(method, path, body)) as unknown as T;
  const begin = (from: string): Promise<StageAnswer> =>
    change('POST', `/accounts/${account}/stage`, { card, from });
  const put = (stage: StageAnswer, field: string, value: string): Promise<StageFieldAnswer> =>
    change('POST', `/secrets/stage/${stage.stageId}/${field}`, { value });
  /** The login is typed on the phone, and what it gives can be signed. */
  const entered = async () => {
    const a = await begin('sheet');
    assert.deepEqual([a.address, a.fields], [`${SHOP}/`, ['username', 'password']]);
    assert.deepEqual(await put(a, 'username', NAME), {});
    const { token = '' } = await put(a, 'password', PASSWORD);
    const { address, attempt } = a;
    return (more: JsonObject = {}): Promise<FillAnswer> =>
      change('POST', `/accounts/${account}/fill`, {
        authority: phone.own({
          ...{ kind: 'site_fill', account, address, attempt, token, keep: false },
          ...more,
        }) as unknown as JsonObject,
      });
  };
  return {
    account,
    card,
    change,
    begin,
    put,
    entered,
    run: String(d.rows('SELECT id FROM runs')[0]?.['id']),
  };
}
const isIn = (d: WholeDaemon): unknown => d.rows('SELECT phase, outcome FROM sign_ins ORDER BY rowid').at(-1);

test(
  'daemon.credentials: a message, the login and a code from the phone, one signature, and the bot reads on',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    let isThere = false;
    const sent: string[] = [];
    web.set('/', () => ({ body: isThere ? '<title>Club</title><h1>Your orders</h1>' : LOGIN }));
    web.set('/session', (_n, r) => {
      sent.push(r.body);
      return { body: ASKS };
    });
    web.set('/code', (_n, r) => {
      isThere = new URLSearchParams(r.body).get('otp') === CODE;
      return { body: isThere ? '<h1>Hello</h1>' : ASKS };
    });
    const d = await shop(t, web, [ASKS_TO, says('You are signed in to the shop.')]);
    const { card, change, begin, put, entered, run } = await sheet(d);

    // The owner thinks better of it, and begins again.
    const first = await begin('sheet');
    await change('DELETE', `/secrets/stage/${first.stageId}`);
    await assert.rejects(put(first, 'username', NAME), { code: 'not_found' });

    // A signature for another page ends the sign-in, and the right one comes too late then.
    const wrong = await entered();
    await assert.rejects(wrong({ address: `${SHOP}/other` }), { code: 'approval_mismatch' });
    await assert.rejects(wrong(), { code: 'conflict' });
    assert.equal(sent.length, 0);

    const fill = await entered();
    assert.equal((await fill()).why, 'needs_code');
    const right = await put(await begin('code'), 'code', CODE);
    // The site shows no name, so the owner looks at the page and says that it is them.
    assert.equal(right.result?.why, 'to_confirm');
    assert.equal(cards(d, 'sign_in')[0]?.['state'], 'open');
    await change('POST', `/cards/${card}/answer`, { answer: { action: 'done' } });

    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    assert.deepEqual({ ...(isIn(d) as object) }, { phase: 'over', outcome: 'ok' });
    d.script.check();
    assert.deepEqual(
      sent.map((body) => new URLSearchParams(body).get('pass')),
      [PASSWORD],
    );
    assert.equal(d.mac.stage.stages.size, 0);

    // scan.recorded_run: not in what the model was told, not in the log, and in no file or row, however it is written.
    const seen = new Map([
      ['a request', d.script.seen.map((s) => JSON.stringify(s)).join('')],
      ['the log', d.lines.join('')],
    ]);
    assert.ok(!/"type":"image"/.test(seen.get('a request') ?? ''), 'no picture of it');
    for (const secret of [PASSWORD, CODE])
      assert.deepEqual([...finds(secret, seen), ...lies(d, secret)], [], 'while it runs');
    assert.deepEqual(finds(NAME, seen), []);
    await d.stop();
    for (const secret of [PASSWORD, CODE])
      assert.deepEqual(finds(secret, filesIn(d.root)), [], 'when all has ended');
    // The same look finds what is there.
    writeFileSync(join(d.root, 'kept.txt'), Buffer.from(PASSWORD).toString('base64'));
    assert.notDeepEqual(finds(PASSWORD, filesIn(d.root)), []);
  },
);

test(
  'daemon.from_connections: the owner signs in from Connections with no bot in it, keeps the login, and says who it is',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    let isThere = false;
    const sent: (string | null)[] = [];
    // It shows nobody's name.
    web.set('/', () => ({ body: isThere ? '<title>Club</title><h1>Your orders</h1>' : LOGIN }));
    web.set('/session', (_n, r) => {
      sent.push(new URLSearchParams(r.body).get('pass'));
      isThere = true;
      return { body: '<title>Club</title><h1>Hello</h1>' };
    });
    const d = await shop(t, web, []);
    const { phone } = d;
    const change = async <T>(method: string, path: string, body: JsonObject = {}): Promise<T> =>
      (await phone.change(method, path, body)) as unknown as T;
    const { accounts } = await change<AccountAnswer>('POST', '/accounts', {
      ...{ service: 'site', space: 'personal', label: 'Mine', definition: { address: SHOP } },
    });
    const account = accounts[0]?.id ?? assert.fail('nothing was made');
    // As `Workspace.openSite` of the app has it: two fields and no way back, and the same request again while none is answered.
    const asks = (clientOpId = randomUUID()) => {
      const once = async (): Promise<SignInAnswer> =>
        (await phone.call('POST', `/accounts/${account}/reauth`, {
          ...{ clientOpId, mode: 'sign_in' },
        })) as unknown as SignInAnswer;
      return once;
    };
    const tabs = (): number => d.host.port('browser').tabs.all.length;
    const stands = () => {
      const [row] = d.rows('SELECT state, binding, config FROM accounts WHERE id = ?', account);
      const config = JSON.parse(String(row?.['config'])) as JsonObject & { kept?: JsonObject | null };
      return { state: row?.['state'], binding: Number(row?.['binding']), config };
    };
    const onPage = async (once = asks()) => {
      const { status, card = '', site } = await once();
      assert.equal(status, 'on_page');
      return { card, site: site ?? assert.fail('no page') };
    };
    /** As the sheet does it: the fields, one signature, and then the word on the card. */
    const signsIn = async (card: string, password: string, same?: boolean): Promise<string> => {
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
      const went = await fill();
      assert.equal(went.why, 'to_confirm', 'the site shows no name');
      await change('POST', `/cards/${card}/answer`, {
        answer: { action: 'done', ...(same === undefined ? {} : { same }) },
      });
      await until('it is noted', () => stands().state === 'ok');
      await until('it is kept', () => (d.rows('SELECT was_kept FROM sign_ins WHERE id = ?', attempt)[0]?.['was_kept'] ?? 0) === 1);
      const later = await fill();
      assert.deepEqual([later.ok, later.kept], [true, true], 'the same request hears how it ended');
      await until('its page is closed', () => tabs() === 0);
      return attempt;
    };

    // Without a talk nobody could say that they are done, so no page opens.
    await assert.rejects(asks()(), { code: 'conflict' });
    assert.equal(tabs(), 0);
    await d.thread();
    const once = asks();
    const [first, again] = await Promise.all([once(), once()]);
    assert.deepEqual(again, first, 'one page for a request that came twice');
    const one = await onPage();
    assert.deepEqual([one.card, tabs()], [first.card, 1], 'and for another device');
    assert.deepEqual([one.site.label, one.site.address, one.site.asksSame], ['Mine', SHOP, undefined]);
    await signsIn(one.card, PASSWORD);
    assert.deepEqual(await once(), { status: 'connected' }, 'the first request, asked once more');

    const { items } = (await phone.call('GET', '/vault/items')) as unknown as VaultItemsAnswer;
    assert.deepEqual(
      items.map(({ title, kind, choice }) => [title, kind, choice]),
      [['Mine', 'login', 'ask']],
    );
    const values = (): unknown[] =>
      d
        .rows('SELECT envelope, host_wrap FROM vault_versions ORDER BY version')
        .map((v) =>
          d.mac.vault.read(
            JSON.parse(String(v['envelope'])) as VaultEnvelope,
            JSON.parse(String(v['host_wrap'])) as VaultWrap,
          ),
        );
    assert.deepEqual(values(), [{ user: NAME, password: PASSWORD }]);
    const { binding, config } = stands();
    assert.deepEqual([config['item'], config.kept?.['version']], [items[0]?.id, 1]);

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
    assert.equal(stands().binding, binding, 'whatever was allowed to it stays');
    assert.deepEqual([stands().config['item'], stands().config.kept?.['version']], [items[0]?.id, 2]);
    assert.deepEqual(values().at(-1), { user: NAME, password: `${PASSWORD}-new` });
    assert.deepEqual(sent, [PASSWORD, `${PASSWORD}-new`]);

    // The owner signs in by hand, and it is another account.
    forgets();
    const three = await onPage();
    isThere = true;
    await assert.rejects(
      change('POST', `/cards/${three.card}/answer`, { answer: { action: 'done', same: 'no' } }),
      { code: 'invalid_argument' },
    );
    await change('POST', `/cards/${three.card}/answer`, { answer: { action: 'done', same: false } });
    await until('it is noted', () => stands().state === 'ok');
    assert.equal(stands().binding, binding + 1);
    assert.equal(stands().config.kept, null, 'the login that is kept is not theirs');
    await until('its page is closed', () => tabs() === 0);
    assert.deepEqual(d.script.seen, [], 'no model had a part in it');

    for (const secret of [PASSWORD, NAME]) assert.deepEqual(lies(d, secret), [], 'in no file and no row');
    assert.deepEqual(finds(PASSWORD, new Map([['the log', d.lines.join('')]])), []);
  },
);

test(
  'daemon.killed: a daemon that dies while the site has the login sends it no second time, and the bot hears so',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    let sent = 0;
    const [arrived, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    web.set('/', { body: LOGIN });
    web.set('/session', async () => {
      sent += 1;
      arrived.resolve();
      await go.promise;
      return { body: ASKS };
    });
    const d = await shop(t, web, [ASKS_TO]);
    const { entered, run } = await sheet(d);
    const answer = (await entered())().catch(() => undefined);
    await arrived.promise;
    // What a kill in this moment leaves behind. Whatever this daemon still writes is not a part of it.
    const { database } = dataDir(d.root);
    await d.store.snapshotInto(`${database}.crash`);
    go.resolve();
    await d.stop();
    await answer;
    for (const tail of ['-wal', '-shm']) rmSync(`${database}${tail}`, { force: true });
    copyFileSync(`${database}.crash`, database);
    rmSync(`${database}.crash`);

    const next = await shop(t, web, [says('I do not know whether it worked.')], d);
    const state = await next.settled(run, 'needs_owner');
    const heard = next.script.seen.map((s) => textOf(s).slice(-600));
    assert.equal(state, 'succeeded', [...next.script.faults, ...heard].join('\n---\n'));
    assert.deepEqual({ ...(isIn(next) as object) }, { phase: 'over', outcome: 'unconfirmed' });
    assert.match(textOf(next.script.seen.at(-1)), /nobody knows whether it worked/);
    assert.equal(sent, 1);
  },
);

test(
  'daemon.profile: neither the name, the password nor the code is in a file of Chrome, also where a form sends itself',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    let isThere = false;
    const sent: string[] = [];
    // Each page has one plain field, and goes on by itself at the last character of what belongs there.
    const asks = (title: string, to: string, input: string, length: number): string =>
      `<title>${title}</title><form method=post action="${to}"><label>${title} <input ${input}></label><button>Go on</button></form>
      <script>const i = document.querySelector('input');
      i.addEventListener('input', () => { if (i.value.length === ${length}) i.form.requestSubmit() })</script>`;
    web.set('/', () => ({
      body: isThere
        ? '<title>Club</title><h1>Your orders</h1>'
        : asks('Sign in', '/name', 'name=mail type=text autocomplete=username', NAME.length),
    }));
    web.set('/name', (_n, r) => {
      sent.push(r.body);
      return {
        body: `<title>Login</title><h1>Enter your password</h1><form method=post action="/session">
          <label>Password <input name=pass type=password autocomplete=current-password></label><button>Sign in</button></form>`,
      };
    });
    web.set('/session', (_n, r) => {
      sent.push(r.body);
      return { body: asks('Code', '/code', 'name=otp type=text autocomplete=one-time-code', CODE.length) };
    });
    web.set('/code', (_n, r) => {
      sent.push(r.body);
      isThere = new URLSearchParams(r.body).get('otp') === CODE;
      return { body: '<h1>Hello</h1>' };
    });
    const d = await shop(t, web, [ASKS_TO, says('You are signed in to the shop.')]);
    const { card, account, change, put, run } = await sheet(d);
    const { phone } = d;
    const a = await change<StageAnswer>('POST', `/accounts/${account}/stage`, { card, from: 'sheet' });
    let token = '';
    for (const field of a.fields)
      token = (await put(a, field, field === 'username' ? NAME : PASSWORD)).token ?? token;
    const authority = phone.own({
      ...{ kind: 'site_fill', account, address: a.address, attempt: a.attempt, token, keep: false },
    }) as unknown as JsonObject;
    const went = await change<FillAnswer>('POST', `/accounts/${account}/fill`, { authority });
    assert.equal(went.why, 'needs_code');
    const code = await change<StageAnswer>('POST', `/accounts/${account}/stage`, { card, from: 'code' });
    assert.equal((await put(code, 'code', CODE)).result?.why, 'to_confirm');
    await change('POST', `/cards/${card}/answer`, { answer: { action: 'done' } });
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    assert.deepEqual(
      sent.map((body) => [...new URLSearchParams(body).values()]),
      [[NAME], [PASSWORD], [CODE]],
      'each went once',
    );
    for (const secret of [NAME, PASSWORD, CODE]) assert.deepEqual(lies(d, secret), [], 'while it runs');
    // At its end Chrome writes down what it had open, with what was sent there.
    await d.stop();
    for (const secret of [NAME, PASSWORD, CODE])
      assert.deepEqual(finds(secret, filesIn(d.root)), [], 'when all has ended');
  },
);

test(
  'daemon.profile_site: what the site itself does with the name or the code is its own, and the password is in no file even then',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    let isThere = false;
    web.set('/', () => ({
      body: isThere
        ? '<title>Club</title><h1>Your orders</h1>'
        : `<title>Sign in</title><form method=get action="/password"><label>Mail <input name=email type=email autocomplete=username></label><button>Go on</button></form>`,
    }));
    // The name stands in the address of the next page.
    web.set('/password', {
      body: `<title>Login</title><h1>Enter your password</h1><form method=post action="/session">
        <label>Password <input name=pass type=password autocomplete=current-password></label><button>Sign in</button></form>`,
    });
    // Its script copies the boxes of the code into a hidden field.
    const box = '<input inputmode=numeric maxlength=1 aria-label=Digit>';
    web.set('/session', {
      body: `<title>Code</title><form method=post action="/code">${box.repeat(6)}<input type=hidden name=otp><button>Verify</button></form>
        <script>const f = document.forms[0]; f.addEventListener('input', () => { f.otp.value = [...f.querySelectorAll('[maxlength]')].map((e) => e.value).join('') })</script>`,
    });
    const code = '738291';
    web.set('/code', (_n, r) => {
      isThere = new URLSearchParams(r.body).get('otp') === code;
      return { body: '<h1>Hello</h1>' };
    });
    const d = await shop(t, web, [ASKS_TO, says('You are signed in to the shop.')]);
    const { card, change, begin, put, entered, run } = await sheet(d);
    assert.equal((await (await entered())()).why, 'needs_code');
    assert.equal((await put(await begin('code'), 'code', code)).result?.why, 'to_confirm');
    await change('POST', `/cards/${card}/answer`, { answer: { action: 'done' } });
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    await d.stop();
    assert.deepEqual(finds(PASSWORD, filesIn(d.root)), []);
    // Nothing of ours can keep these out, so what Chrome does with them is only told (rule o).
    for (const [what, secret] of Object.entries({ name: NAME, code }))
      t.diagnostic(
        `${what} by the site itself: ${finds(secret, filesIn(d.root)).join(', ') || 'in no file'}`,
      );
  },
);
