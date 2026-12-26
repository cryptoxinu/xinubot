import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { FillAnswer, JsonObject, StageAnswer, StageFieldAnswer } from '@xinu/proto';
import { dataDir } from '../../src/store/datadir.ts';
import { FakeConnections } from '../support/browser-lab.ts';
import { cards, says, started } from '../support/browser-turns.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const SHOP = 'https://shop.example.com';
const NAME = 'canary-robin@example.com';
const PASSWORD = 'canary-7312-Quill&x';
const CODE = '481516';
const LOGIN = `<title>Login</title><form method=post action="/session">
  <label>Mail <input name=mail type=email autocomplete=username></label>
  <label>Password <input name=pass type=password autocomplete=current-password></label><button>Sign in</button></form>`;
const ASKS = `<title>Code</title><form method=post action="/code">
  <label>Code <input name=otp inputmode=numeric autocomplete=one-time-code></label><button>Go on</button></form>`;

/** Every byte that the daemon has in its data folder, which is all that outlives it. */
const written = (root: string): Buffer[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    // What Chrome keeps of the site it is signed in to is the owner's session, and holds no password.
    .filter((f) => f.isFile() && !f.parentPath.includes('profiles'))
    .map((f) => readFileSync(join(f.parentPath, f.name)));

/** The daemon with a Chrome, invented sites, and connections that note who is signed in. */
async function shop(t: TestContext, web: FixtureWeb, turns: Turn[], again?: WholeDaemon) {
  const connections = new FakeConnections();
  let d: WholeDaemon | null = null;
  connections.onSignedIn = (id) => {
    d?.store.tx((x) => x.prepare("UPDATE accounts SET state = 'ok' WHERE id = ?").run([id]));
  };
  d = await started(t, web, turns, {
    swap: (m) =>
      m.name === 'browser'
        ? {
            ...m,
            wire(h) {
              h.provide('siteConnections', connections);
              m.wire(h);
            },
          }
        : m,
    ...(again === undefined
      ? {}
      : { again: { root: again.root, secrets: Object.fromEntries(again.mac.secrets) } }),
  });
  assert.equal(await d.host.need('credentials'), 'ready');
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

    // Not in what the model was told, not in the log, and in no file.
    const seen = d.script.seen.map((s) => textOf(s)).join('') + d.lines.join('');
    for (const secret of [NAME, PASSWORD, CODE]) {
      assert.ok(!seen.includes(secret), 'what a model or the log was told');
      for (const bytes of written(d.root)) assert.ok(!bytes.includes(secret), 'a file');
    }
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
    assert.equal(await next.settled(run, 'needs_owner'), 'succeeded', next.lines.slice(-8).join(''));
    assert.deepEqual({ ...(isIn(next) as object) }, { phase: 'over', outcome: 'unconfirmed' });
    assert.match(textOf(next.script.seen.at(-1)), /nobody knows whether it worked/);
    assert.equal(sent, 1);
  },
);
