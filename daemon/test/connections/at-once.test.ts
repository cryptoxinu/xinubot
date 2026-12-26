import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rowOf, signInOf, stateOf } from '../../src/connections/rows.ts';
import { XinuError } from '../../src/errors.ts';
import { type ConnectionsTest, GOOGLE_CLIENT, connectionsStart, over } from '../support/connections-start.ts';
import { alex, sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { until } from '../support/model-lab.ts';

// A service or a helper that is slow, and what the owner does meanwhile.

const DAY = 24 * 60 * 60_000;
const APP = { redirect: { kind: 'app_scheme' } };
const tokensOf = (x: ConnectionsTest, id: string) =>
  Object.values(x.keychain.bundle(id)?.slots ?? {})[0]?.tokens;

test('start.slow_service: a service that hangs while the daemon starts keeps nobody from the page', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  x.clock.set(DAY);
  const held = Promise.withResolvers<void>();
  t.after(() => void held.resolve());
  x.auth.google.beforeRenewal = () => held.promise;
  await x.restart();
  await until('the renewal is under way', () => x.auth.google.count.renewals === 1);
  await x.clock.advance(11_000);
  assert.deepEqual(
    x.health().filter((h) => h.module === 'connections'),
    [{ module: 'connections', state: 'ready' }],
  );
  await x.route('POST /accounts/{id}/pause', { params: { id: v.id } });
  assert.equal((await x.view(v.id)).words, 'paused');
});

test('flow.own_attempt: an old answer that fails does not end the sign-in that was begun after it', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('mcp_open');
  const at = x.auth.mcpOpen;
  const held = Promise.withResolvers<void>();
  let isAsked = false;
  at.beforeExchange = () => ((isAsked = true), held.promise);
  const old = x.finish(id, at.consent((await x.open(id, APP)).url, { as: sam }));
  await until('the first is on its way', () => isAsked);
  const { url } = await x.open(id, APP);
  at.refuses = { error: 'invalid_grant' };
  held.resolve();
  await assert.rejects(old);
  at.refuses = null;
  assert.equal((await x.finish(id, at.consent(url, { as: sam }))).status, 'connected');
});

/** A row at Google that only has to be signed in to. */
async function atGoogle(x: ConnectionsTest): Promise<string> {
  const { id } = await x.add('google');
  await x.setUp(id, { client_id: GOOGLE_CLIENT, client_secret: 'the-secret-of-the-program' });
  return id;
}
for (const [who, first] of [
  ['the same person', sam],
  ['somebody else', alex],
  // This one would have to be asked for, and nobody could answer.
  ['an account of the other space', samAtWork],
] as const)
  test(`flow.own_attempt: an old answer that succeeds for ${who} is refused, and the later sign-in connects`, async (t) => {
    const x = await connectionsStart(t);
    const id = await atGoogle(x);
    const at = x.auth.google;
    const held = Promise.withResolvers<void>();
    let isAsked = false;
    at.beforeExchange = () => ((isAsked = true), held.promise);
    const old = assert.rejects(x.finish(id, at.consent((await x.open(id)).url, { as: first })), over);
    await until('the first is on its way', () => isAsked);
    const { url } = await x.open(id);
    held.resolve();
    await old;
    // Google ends all that a person gave at once, so nothing is ended there as long as this may be the same person.
    assert.deepEqual([at.count.revocations, at.alive(first).length], [0, 1]);
    assert.equal((await x.finish(id, at.consent(url, { as: sam }))).status, 'connected');
    const v = await x.view(id);
    assert.deepEqual([v.label, v.words], [sam.email, 'working']);
    if (first.id !== sam.id) await until('the older access has ended', () => at.alive(first).length === 0);
    assert.equal(at.count.revocations, first.id === sam.id ? 0 : 1);
    assert.equal((await x.check(id)).status, 'connected');
  });

test('flow.own_attempt: what an old answer brought is given back when the later sign-in comes to nothing', async (t) => {
  const x = await connectionsStart(t);
  const id = await atGoogle(x);
  const at = x.auth.google;
  const held = Promise.withResolvers<void>();
  let isAsked = false;
  at.beforeExchange = () => ((isAsked = true), held.promise);
  const old = assert.rejects(x.finish(id, at.consent((await x.open(id)).url, { as: sam })), over);
  await until('the first is on its way', () => isAsked);
  const { state } = await x.open(id);
  held.resolve();
  await old;
  assert.equal(at.alive(sam).length, 1);
  await assert.rejects(x.finish(id, { state, error: 'access_denied' }));
  await until('the access has ended', () => at.alive(sam).length === 0);
  assert.equal((await x.view(id)).words, 'not_finished');
});

test('flow.half: a sign-in that is open is not cleared away, whatever the clock says', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('mcp_open');
  const { url } = await x.open(id, APP);
  x.clock.set(8 * DAY);
  await x.port('connections').tidy();
  assert.equal((await x.finish(id, x.auth.mcpOpen.consent(url, { as: sam }))).status, 'connected');
});

test('flow.half: what was signed in while the old tries were cleared away keeps its secret', async (t) => {
  const x = await connectionsStart(t);
  const [first, second] = [await x.add('lists'), await x.add('mcp_open')];
  x.clock.set(8 * DAY);
  const held = Promise.withResolvers<void>();
  let isHeld = false;
  x.keychain.meets = (method, name) => {
    if (method !== 'system.secret_delete' || !name.endsWith(first.id)) return Promise.resolve();
    isHeld = true;
    return held.promise;
  };
  const tidied = x.port('connections').tidy();
  await until('the first is being cleared away', () => isHeld);
  await x.signIn(second.id, x.auth.mcpOpen, sam);
  held.resolve();
  await tidied;
  assert.deepEqual(
    (await x.list()).accounts.map((v) => [v.id, v.words]),
    [[second.id, 'working']],
  );
  assert.equal((await x.check(second.id)).status, 'connected');
});

for (const point of ['the exchange', 'the proof'])
  test(`flow.removed_meanwhile: a first sign-in that is removed during ${point} leaves no access behind`, async (t) => {
    const x = await connectionsStart(t);
    const { id } = await x.add('mcp_open');
    const held = Promise.withResolvers<void>();
    let isAsked = false;
    const wait = (): Promise<void> => ((isAsked = true), held.promise);
    if (point === 'the proof') x.waits.proof = wait;
    else x.auth.mcpOpen.beforeExchange = wait;
    const done = assert.rejects(x.signIn(id, x.auth.mcpOpen, sam));
    await until('it is under way', () => isAsked);
    await x.route('DELETE /accounts/{id}', { params: { id } });
    await until('the row is gone', () => x.row(id)['id'] === undefined);
    held.resolve();
    await done;
    assert.deepEqual([x.auth.mcpOpen.alive(sam).length, x.keychain.bundle(id)], [0, null]);
  });

test('slot.repair: the tidying of a start keeps what was signed in meanwhile, and runs once', async (t) => {
  const x = await connectionsStart(t);
  x.keys.keys.set('k', sam);
  const first = await x.add('lists');
  await x.enter(first.id, { key: 'k' });
  await x.check(first.id);
  const second = await x.connect('google', x.auth.google, samAtWork, { space: 'work' });
  const held = Promise.withResolvers<void>();
  let asked = 0;
  x.keychain.meets = (method, name) => {
    if (method !== 'system.secret_get' || !name.endsWith(first.id)) return Promise.resolve();
    asked += 1;
    return held.promise;
  };
  const c = x.port('connections');
  const both = Promise.all([c.repair(), c.repair()]);
  await until('the first is looked at', () => asked > 0);
  await x.signIn(second.id, x.auth.google, samAtWork);
  held.resolve();
  await both;
  assert.equal(asked, 1);
  assert.deepEqual(Object.keys(x.keychain.bundle(second.id)?.slots ?? {}), ['2']);
  assert.equal((await x.check(second.id)).status, 'connected');
});

test('renew.not_stored: a new token that the Keychain did not take is used, and stored as soon as it does', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const v = await x.connect('mcp_open', x.auth.mcpOpen, sam);
  const spent = tokensOf(x, v.id)?.refresh;
  let isAway = true;
  x.keychain.meets = (method) =>
    isAway && method === 'system.secret_store'
      ? Promise.reject(new XinuError('tool_failed', 'Xinu Host does not answer'))
      : Promise.resolve();
  const read = (): Promise<string> => x.port('connections').use(v.id, 'personal', (c) => c.token());
  x.clock.set(DAY);
  await x.clock.jump(59 * 60_000);
  const access = await read();
  assert.equal(x.auth.mcpOpen.count.renewals, 1);
  await x.job('connections.renew');
  assert.deepEqual([tokensOf(x, v.id)?.refresh, (await x.view(v.id)).words], [spent, 'working']);
  // Its time runs out before the Keychain is back: nothing is renewed from a token that could be lost.
  await x.clock.jump(2 * 60 * 60_000);
  await assert.rejects(read());
  assert.equal(x.auth.mcpOpen.count.renewals, 1);
  isAway = false;
  await x.job('connections.renew');
  assert.notEqual(tokensOf(x, v.id)?.refresh, spent);
  assert.notEqual(await read(), access);
  await x.restart();
  assert.equal((await x.check(v.id)).status, 'connected');
  assert.deepEqual(x.cards('sign_in'), []);
});

test('renew.not_stored: a removal ends the token that is only in memory', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('mcp_open', x.auth.mcpOpen, sam);
  x.keychain.meets = (method) =>
    method === 'system.secret_store'
      ? Promise.reject(new XinuError('tool_failed', 'Xinu Host does not answer'))
      : Promise.resolve();
  await x.clock.jump(55 * 60_000);
  await x.job('connections.renew');
  // The access that the Keychain holds is over by then.
  await x.clock.jump(10 * 60_000);
  await x.route('DELETE /accounts/{id}', { params: { id: v.id } });
  await until('it is gone', () => x.row(v.id)['id'] === undefined);
  assert.equal(x.auth.mcpOpen.alive(sam).length, 0);
  assert.equal(x.keychain.secrets.size, 0);
});

test('flow.issuer: Google may write itself without https in the id token, and nobody else', async (t) => {
  const x = await connectionsStart(t);
  for (const [service, iss] of [
    ['google', 'accounts.google.com'],
    ['microsoft', 'login.microsoftonline.com'],
  ] as const) {
    const { profile } = x.auth[service];
    const before = profile.claims?.bind(profile);
    if (before === undefined) assert.fail('it says nothing of the person');
    profile.claims = (p, client) => ({ ...before(p, client), iss });
    t.after(() => void (profile.claims = before));
    const signed = x.connect(service, x.auth[service], sam);
    if (service === 'google') assert.equal((await signed).words, 'working');
    else await assert.rejects(signed);
  }
});

test('late_no: a renewal of the old access that is refused after a new sign-in says nothing of the new one', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const at = x.auth.google;
  const v = await x.connect('google', at, sam);
  at.end(sam);
  const held = Promise.withResolvers<void>();
  at.beforeRenewal = () => held.promise;
  await x.clock.jump(55 * 60_000);
  const renewing = x.job('connections.renew');
  await until('the renewal is under way', () => at.count.renewals === 1);
  await x.signIn(v.id, at, sam);
  held.resolve();
  await renewing;
  await x.clock.advance(0);
  assert.deepEqual([(await x.view(v.id)).words, x.cards('sign_in')], ['working', []]);
  assert.equal((await x.check(v.id)).status, 'connected');
});

test('late_no: two parts that were refused with the same old token are one renewal, and no card', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const at = x.auth.google;
  const v = await x.connect('google', at, sam);
  const [mail = '', calendar = ''] = (v.parts ?? []).map((p) => p.id);
  const c = x.port('connections');
  const read = (): number => x.web.hits('api.example.com/google');
  at.expire();
  c.reportFailure(mail, 'expired');
  await until('the token is renewed', () => at.count.renewals === 1);
  await x.clock.advance(0);
  let before = read();
  c.reportFailure(calendar, 'expired');
  await until('the service is asked how it is', () => read() > before);
  await x.clock.advance(0);
  assert.deepEqual([(await x.view(v.id)).words, x.cards('sign_in')], ['working', []]);
  // One that the service really has ended is said at once.
  at.end(sam);
  before = read();
  c.reportFailure(calendar, 'expired');
  await until('the card', () => x.cards('sign_in').some((y) => y.state === 'open'));
  assert.equal((await x.view(v.id)).words, 'needs_you');
});

for (const reason of ['expired', 'revoked', 'key_rejected'] as const)
  test(`late_no: "${reason}" to an old key says nothing of the new one, and to the one in force it is one card`, async (t) => {
    const x = await connectionsStart(t);
    x.thread();
    const { id } = await x.add('lists');
    const c = x.port('connections');
    const row = () => x.read((r) => stateOf(rowOf(r, id)));
    for (const key of ['one', 'two']) {
      x.keys.keys.clear();
      x.keys.keys.set(key, sam);
      await x.enter(id, { key });
      await x.check(id);
    }
    const now = row().inForce;
    // With the key that it was met with, and without a word of that.
    for (const old of [now - 1, undefined]) {
      await x.clock.advance(1000);
      c.reportFailure(id, reason, undefined, old);
      await until('the service was asked how it is', () => row().lastCheck === x.clock.now());
      await x.clock.advance(0);
      assert.deepEqual([(await x.view(id)).words, x.cards('sign_in')], ['working', []]);
    }
    // What was met with this very key is so, whatever a check says: it may look at less than a call does.
    c.reportFailure(id, reason, undefined, now);
    await until('the card', () => x.cards('sign_in').some((y) => y.state === 'open'));
    assert.equal((await x.view(id)).words, 'needs_you');
  });

test('sign_in.number: one that was used is never used again, also when the Keychain has lost what was under it', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('lists');
  const signIn = (): string => x.read((r) => signInOf(r, rowOf(r, id)));
  const seen: string[] = [];
  for (const key of ['one', 'two', 'three']) {
    x.keys.keys.set(key, sam);
    await x.enter(id, { key });
    await x.check(id);
    seen.push(signIn());
    x.keychain.secrets.clear();
  }
  assert.equal(new Set(seen).size, 3, seen.join(' '));
});

test('late_no: a key that the service has ended is one card, also when nobody says which key it was', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const { id } = await x.add('lists');
  x.keys.keys.set('one', sam);
  await x.enter(id, { key: 'one' });
  await x.check(id);
  x.keys.keys.clear();
  x.port('connections').reportFailure(id, 'expired');
  await until('the card', () => x.cards('sign_in').some((y) => y.state === 'open'));
  assert.equal((await x.view(id)).words, 'needs_you');
});

for (const [n, what] of [
  [1, 'how it is'],
  [3, 'the proof'],
] as const)
  test(`pause.check: a pause while "Check now" asks for ${what} ends it, and no key is handed out after it`, async (t) => {
    const x = await connectionsStart(t);
    x.keys.keys.set('k', sam);
    const { id } = await x.add('lists');
    await x.enter(id, { key: 'k' });
    await x.check(id);
    const held = Promise.withResolvers<void>();
    t.after(() => void held.resolve());
    let asked = 0;
    x.keys.before = () => (++asked === n ? held.promise : Promise.resolve());
    const checked = x.check(id).then(
      () => 'connected',
      (e: unknown) => (e as XinuError).code,
    );
    await until('it is under way', () => asked === n);
    // The service never answers, and the pause does not wait for it.
    let isPaused = false;
    void x.route('POST /accounts/{id}/pause', { params: { id } }).then(() => (isPaused = true));
    await until('the pause is answered', () => isPaused);
    held.resolve();
    assert.deepEqual([await checked, asked], ['paused', n]);
    assert.equal((await x.view(id)).words, 'paused');
  });

test('pause.check: a part that is paused while the whole is checked is not asked, and the rest is', async (t) => {
  const x = await connectionsStart(t);
  const at = x.auth.google;
  const v = await x.connect('google', at, sam);
  const files = v.parts?.find((p) => p.name === 'Files')?.id ?? '';
  const held = Promise.withResolvers<void>();
  let isAsked = false;
  at.beforeRead = () => ((isAsked = true), held.promise);
  const before = x.web.asked.length;
  const checked = x.check(v.id);
  await until('the first part is asked', () => isAsked);
  await x.route('POST /accounts/{id}/pause', { params: { id: files } });
  held.resolve();
  assert.equal((await checked).status, 'connected');
  const paths = x.web.asked.slice(before).map((a) => a.path);
  assert.ok(paths.some((p) => p.includes('calendar.read')));
  assert.ok(!paths.some((p) => p.includes('files.read')), 'the paused part was asked');
});
