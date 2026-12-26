import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FillAnswer, JsonObject, StageAnswer, StageFieldAnswer } from '@xinu/proto';
import { FakeConnections } from '../support/browser-lab.ts';
import { cards, says, started } from '../support/browser-turns.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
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

test(
  'daemon.credentials: a message, the login and a code from the phone, one signature, and the bot reads on',
  { skip: noChrome },
  async (t) => {
    const web = await startFixtureWeb(t);
    let isIn = false;
    const sent: string[] = [];
    web.set('/', () => ({ body: isIn ? '<title>Club</title><h1>Your orders</h1>' : LOGIN }));
    web.set('/session', (_n, r) => {
      sent.push(r.body);
      return { body: ASKS };
    });
    web.set('/code', (_n, r) => {
      isIn = new URLSearchParams(r.body).get('otp') === CODE;
      return { body: isIn ? '<h1>Hello</h1>' : ASKS };
    });
    const connections = new FakeConnections();
    let d: WholeDaemon | null = null;
    connections.onSignedIn = (id) => {
      d?.store.tx((x) => x.prepare("UPDATE accounts SET state = 'ok' WHERE id = ?").run([id]));
    };
    d = await started(
      ...([t, web] as const),
      [
        {
          events: [
            { tool_call: { name: 'sign_in', args: { op: 'sign_in', site: SHOP } } },
            { stop: 'tool_calls' },
          ],
        },
        says('You are signed in to the shop.'),
      ],
      {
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
      },
    );
    assert.equal(await d.host.need('credentials'), 'ready');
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

    // The owner thinks better of it, and begins again.
    const first = await begin('sheet');
    await change('DELETE', `/secrets/stage/${first.stageId}`);
    await assert.rejects(put(first, 'username', NAME), { code: 'not_found' });

    const a = await begin('sheet');
    assert.deepEqual([a.address, a.fields], [`${SHOP}/`, ['username', 'password']]);
    assert.deepEqual(await put(a, 'username', NAME), {});
    const { token = '' } = await put(a, 'password', PASSWORD);
    const { address, attempt } = a;
    const fill = (more: JsonObject = {}): Promise<FillAnswer> =>
      change('POST', `/accounts/${account}/fill`, {
        authority: phone.own({
          ...{ kind: 'site_fill', account, address, attempt, token, keep: false },
          ...more,
        }) as unknown as JsonObject,
      });
    await assert.rejects(fill({ address: `${SHOP}/other` }), { code: 'approval_mismatch' });
    assert.equal(sent.length, 0);
    assert.equal((await fill()).why, 'needs_code');
    const right = await put(await begin('code'), 'code', CODE);
    assert.deepEqual(right.result, { ok: true, words: 'You are signed in.' });

    const run = String(d.rows('SELECT id FROM runs')[0]?.['id']);
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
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
