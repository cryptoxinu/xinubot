import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { connectionFaults } from '../../src/connections/faults.ts';
import { TokenAddress } from '../../src/connections/oauth.ts';
import type { Parts } from '../../src/connections/parts.ts';
import { descriptorNamed } from '../../src/connections/registry.ts';
import { Access } from '../../src/connections/renewal.ts';
import type { AskService, Bundle } from '../../src/connections/types.ts';
import { XinuError } from '../../src/errors.ts';
import { type ConnectionsTest, connectionsStart } from '../support/connections-start.ts';
import { alex, sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { until } from '../support/model-lab.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const tokensOf = (x: ConnectionsTest, id: string) =>
  Object.values(x.keychain.bundle(id)?.slots ?? {})[0]?.tokens;
const openCards = (x: ConnectionsTest) => x.cards('sign_in').filter((c) => c.state === 'open');
const notices = (x: ConnectionsTest) => x.cards('notice').filter((c) => c.state === 'open');
const renewDue = (x: ConnectionsTest): Promise<void> => x.job('connections.renew');

/** The renewals of one account beside those of the daemon. Its requests for a token are held until their signal ends. */
async function renewing(t: TestContext) {
  const x = await connectionsStart(t);
  const { id } = await x.connect('google', x.auth.google, sam);
  const bundle = x.keychain.bundle(id) ?? assert.fail('nothing was kept');
  const signals: (AbortSignal | undefined)[] = [];
  const ask: AskService = (q) => {
    if (q.form === undefined) return x.port('connections').ask(q);
    signals.push(q.signal);
    return new Promise((_, reject) => {
      const end = (): void => reject(new XinuError('tool_failed', 'it was stopped'));
      if (q.signal?.aborted === true) end();
      else q.signal?.addEventListener('abort', end, { once: true });
    });
  };
  const bundles = { read: (): Promise<Bundle> => Promise.resolve(bundle) };
  const noted: string[] = [];
  const access = new Access({
    ...{ clock: x.clock, store: () => x.f.store, ask, bundles },
    tokens: new TokenAddress({ ask, clock: x.clock }),
    log: () => ({ info: () => undefined, error: (event: string) => void noted.push(event) }),
  } as unknown as Parts);
  access.onFailed = (_, reason) => void noted.push(reason);
  return { x, id, bundle, bundles, signals, noted, access };
}

test('renew.stop: a stop of the daemon ends the request of a renewal, and no other one begins', async (t) => {
  const { id, signals, noted, access } = await renewing(t);
  const underWay = access.renew(id);
  const isEnded = assert.rejects(underWay);
  await until('the token is asked for', () => signals.length === 1);
  assert.equal(signals[0]?.aborted, false);
  access.stop();
  await isEnded;
  assert.equal(signals[0]?.aborted, true);
  await assert.rejects(access.renew(id), { code: 'paused' });
  assert.equal(signals.length, 1);
  assert.deepEqual(noted, []);
});

test('renew.stop: a renewal that still reads the Keychain when the daemon stops sends nothing', async (t) => {
  const { id, bundle, bundles, signals, noted, access } = await renewing(t);
  const held = Promise.withResolvers<Bundle>();
  let isRead = false;
  bundles.read = () => {
    isRead = true;
    return held.promise;
  };
  const isEnded = assert.rejects(access.renew(id));
  await until('the Keychain is asked', () => isRead);
  access.stop();
  held.resolve(bundle);
  await isEnded;
  assert.equal(signals.length, 0);
  assert.deepEqual(noted, []);
});

test('renew.stop: the stop of the module is that of its renewals', async (t) => {
  const x = await connectionsStart(t);
  const stop = t.mock.method(Access.prototype, 'stop');
  await x.restart();
  assert.equal(stop.mock.callCount(), 1);
});

test('view.revisions: each change of a row raises its number and is told once', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('google');
  let last = 0;
  const step = async (what: string, fn: () => Promise<unknown>): Promise<void> => {
    const told = x.events('connection.changed').filter((e) => e['accountId'] === id).length;
    await fn();
    const { rev } = await x.view(id);
    assert.ok(rev > last, `${what} does not raise the number`);
    const events = x.events('connection.changed').filter((e) => e['accountId'] === id);
    assert.ok(events.length > told, `${what} is not told`);
    assert.equal(events.at(-1)?.['rev'], rev);
    last = rev;
  };
  last = (await x.view(id)).rev - 1;
  await step('a step of the guide', () => x.check(id));
  const client = {
    client_id: '1234-abcd.apps.googleusercontent.com',
    client_secret: 'the-secret-of-the-program',
  };
  await step('the end of the guide', () => x.setUp(id, client));
  await step('a start', () => x.open(id));
  await step('a sign-in', () => x.signIn(id, x.auth.google, sam));
  await step('a pause', () => x.route('POST /accounts/{id}/pause', { params: { id } }));
  await step('a resume', () => x.resume(id));
});

test('deadline.rotation, expiry.ahead: a renewal moves the end, and a card comes three days before one that stays', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const v = await x.connect('slack', x.auth.slack, samAtWork, { space: 'work' });
  const end = (await x.view(v.id)).deadlines.find((d) => d.kind === 'grant')?.at ?? 0;
  assert.equal(end, x.clock.now() + 30 * DAY);
  await x.clock.jump(20 * DAY);
  await renewDue(x);
  const moved = (await x.view(v.id)).deadlines.find((d) => d.kind === 'grant')?.at;
  assert.equal(moved, x.clock.now() + 30 * DAY);
  await x.clock.jump(11 * DAY);
  await x.port('connections').tidy();
  assert.deepEqual(openCards(x), []);
  assert.deepEqual(
    x
      .port('connections')
      .dates()
      .map((d) => d.name),
    ['Slack'],
  );
  // Nothing renews it any more.
  x.auth.slack.down = true;
  await x.clock.jump(28 * DAY);
  await x.port('connections').tidy();
  await x.port('connections').tidy();
  assert.deepEqual(
    openCards(x).map((c) => c.body),
    [
      {
        ...{ accountId: v.id, reason: 'expired', name: 'Slack', of: 'connection' },
        ahead: (await x.view(v.id)).deadlines[0]?.at,
      },
    ],
  );
  assert.equal((await x.view(v.id)).words, 'working');
  x.auth.slack.down = false;
  await x.signIn(v.id, x.auth.slack, samAtWork);
  assert.deepEqual(openCards(x), []);
});

test('renew.rotation: a token is renewed ten minutes before its end, and kept before it is used', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('mcp_open', x.auth.mcpOpen, sam);
  const first = tokensOf(x, v.id);
  await x.clock.jump(49 * 60_000);
  await renewDue(x);
  assert.equal(x.auth.mcpOpen.count.renewals, 0);
  await x.clock.jump(2 * 60_000);
  await renewDue(x);
  assert.equal(x.auth.mcpOpen.count.renewals, 1);
  const second = tokensOf(x, v.id);
  assert.notEqual(second?.refresh, first?.refresh);
  assert.equal(await x.port('connections').use(v.id, 'personal', (c) => c.token()), second?.access);
  assert.equal((await x.view(v.id)).words, 'working');
});

for (const point of ['token_renewed', 'token_stored'])
  test(`renew.crash: a kill at ${point}`, async (t) => {
    const x = await connectionsStart(t);
    x.thread();
    const v = await x.connect('mcp_open', x.auth.mcpOpen, sam);
    const kill = x.killAt(point);
    // The job of that minute renews it.
    void x.clock.jump(2 * HOUR);
    await until('the kill', () => kill.happened());
    await kill.restarted();
    if (point === 'token_stored') {
      assert.equal((await x.check(v.id)).status, 'connected');
      return;
    }
    // The old token was spent and the new one is lost. It is not guessed: the owner is asked once.
    await until('the card', () => openCards(x).length === 1);
    assert.deepEqual([(await x.view(v.id)).words, (await x.view(v.id)).reason], ['needs_you', 'expired']);
    assert.equal((await x.signIn(v.id, x.auth.mcpOpen, sam)).status, 'connected');
    assert.deepEqual(openCards(x), []);
  });

for (const what of ['paused', 'removed'] as const)
  test(`renew.called_off: an account that is ${what} while another one is renewed is not renewed any more`, async (t) => {
    const x = await connectionsStart(t);
    x.thread();
    // The row that was made first is renewed first. A removal renews once by itself, to end an access that ran out.
    const own = what === 'removed' ? 1 : 0;
    const [slow, at] = [x.auth.google, x.auth.mcpOpen];
    await x.connect('google', slow, sam);
    const { id } = await x.connect('mcp_open', at, sam);
    const held = Promise.withResolvers<void>();
    t.after(() => void held.resolve());
    slow.beforeRenewal = () => held.promise;
    await x.clock.jump(2 * HOUR);
    const renewing = x.job('connections.renew');
    await until('the first is under way', () => slow.count.renewals === 1);
    if (what === 'paused') await x.route('POST /accounts/{id}/pause', { params: { id } });
    else {
      // The service does not let it end the access yet, so the row is still there.
      at.beforeRevocation = () => new Promise(() => undefined);
      await x.route('DELETE /accounts/{id}', { params: { id } });
      await until('its end is under way', () => at.count.revocations === 1);
    }
    held.resolve();
    await renewing;
    await x.clock.advance(0);
    assert.deepEqual([slow.count.renewals, at.count.renewals], [1, own]);
    assert.deepEqual(x.cards('sign_in'), []);
    assert.equal((await x.view(id)).words, what === 'paused' ? 'paused' : 'removing');
    if (what === 'removed') return;
    await x.resume(id);
    assert.equal((await x.check(id)).status, 'connected');
    assert.equal(at.count.renewals, 1);
  });

test('renew.retry: a service that does not answer is asked for an hour and a half before one card comes', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const v = await x.add('lists');
  x.keys.keys.set('k', sam);
  await x.enter(v.id, { key: 'k' });
  await x.check(v.id);
  x.keys.down = true;
  x.port('connections').reportFailure(v.id, 'server_unreachable');
  const asked = (): number => x.web.hits('key.example.com/me');
  let before = asked();
  const after = [5, 15, 15, 15, 15, 15];
  for (const [i, minutes] of [1, 5, 15, 15, 15, 15].entries()) {
    await x.clock.advance(minutes * 60_000);
    await until('the service is asked again', () => asked() > before);
    before = asked();
    await until('the next try is planned', () => x.clock.due.includes((after[i] ?? 15) * 60_000));
    assert.deepEqual([(await x.view(v.id)).words, openCards(x)], ['working', []]);
  }
  await x.clock.advance(15 * 60_000);
  await until('the card', () => openCards(x).length === 1);
  assert.deepEqual(
    [(await x.view(v.id)).words, (await x.view(v.id)).reason],
    ['needs_you', 'server_unreachable'],
  );
  const says = (): (string | undefined)[] => x.tx((tx) => connectionFaults(tx)).map((f) => f.detail);
  assert.deepEqual(says(), ['Lists does not answer. Xinu Bot tries again by itself.']);
  x.keys.down = false;
  await x.clock.advance(15 * 60_000);
  await until('it is back by itself', () => openCards(x).length === 0);
  assert.equal((await x.view(v.id)).words, 'working');
  // Only when it refuses the key there is something to sign in to.
  x.keys.keys.clear();
  await x.check(v.id).catch(() => undefined);
  await until('the card', () => openCards(x).length === 1);
  assert.deepEqual(says(), ['Lists needs you to sign in again. Open Connections.']);
});

test('renew.retry: a thing at home that is without power for hours needs nobody, and is asked again all the same', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const lamp = descriptorNamed('lists') ?? assert.fail('there is no such service');
  lamp.isOftenOff = true;
  const v = await x.add('lists');
  x.keys.keys.set('k', sam);
  await x.enter(v.id, { key: 'k' });
  await x.check(v.id);
  x.keys.down = true;
  x.port('connections').reportFailure(v.id, 'server_unreachable');
  let before = x.web.hits('key.example.com/me');
  for (const minutes of [1, 5, 15, 15, 15, 15, 15, 15, 15]) {
    await until('the next try is planned', () => x.clock.due.includes(minutes * 60_000));
    await x.clock.advance(minutes * 60_000);
    await until('it is asked again', () => x.web.hits('key.example.com/me') > before);
    before = x.web.hits('key.example.com/me');
  }
  await until('the try after that is planned', () => x.clock.due.includes(15 * 60_000));
  assert.deepEqual([(await x.view(v.id)).words, openCards(x)], ['working', []]);
  assert.deepEqual(
    x.tx((tx) => connectionFaults(tx)),
    [],
  );
  // That its key is refused is another matter.
  x.keys.down = false;
  x.keys.keys.clear();
  await x.clock.advance(15 * 60_000);
  await until('the card', () => openCards(x).length === 1);
});

for (const wrong of [DAY, -DAY])
  test(`renew.retry: a clock that is a day ${wrong > 0 ? 'fast' : 'slow'} brings no card`, async (t) => {
    const x = await connectionsStart(t);
    x.thread();
    const v = await x.connect('google', x.auth.google, sam);
    x.clock.set(wrong);
    if (wrong < 0) x.auth.google.expire();
    await x.restart();
    const mail = v.parts?.[0]?.id ?? '';
    await x.port('connections').use(mail, 'personal', (c) => c.token());
    x.port('connections').reportFailure(mail, 'expired');
    await until('one renewal', () => x.auth.google.count.renewals >= 1);
    assert.equal((await x.check(v.id)).status, 'connected');
    assert.deepEqual([openCards(x), (await x.view(v.id)).words], [[], 'working']);
  });

test('needs_you.one_card: five causes are one card and one push, and one tap ends it', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const v = await x.connect('google', x.auth.google, sam);
  x.auth.google.end(sam);
  const c = x.port('connections');
  for (const p of v.parts ?? []) c.reportFailure(p.id, 'expired');
  await until('the card', () => openCards(x).length > 0);
  c.reportFailure(v.id, 'revoked');
  c.reportFailure(v.id, 'expired');
  await x.check(v.id).catch(() => undefined);
  const [card] = openCards(x);
  assert.equal(openCards(x).length, 1);
  assert.equal(x.cards('sign_in').length, 1);
  const pushes = [0, 1, 25].map((hours) => {
    x.clock.set(hours * HOUR);
    return x.tx((tx) => c.mayPush(tx, card?.id ?? ''));
  });
  assert.deepEqual(pushes, [true, false, true]);
  assert.equal((await x.view(v.id)).words, 'needs_you');
  await x.signIn(v.id, x.auth.google, sam);
  assert.deepEqual([openCards(x), (await x.view(v.id)).words], [[], 'working']);
});

test('needs_you.one_card: five accounts at once are one notice', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const ids: string[] = [];
  for (const [i, person] of [
    sam,
    alex,
    samAtWork,
    { ...sam, id: 'four' },
    { ...sam, id: 'five' },
  ].entries()) {
    x.keys.keys.set(`k${i}`, person);
    const { id } = await x.add('lists');
    await x.enter(id, { key: `k${i}` });
    await x.check(id);
    ids.push(id);
  }
  // As a restore leaves them.
  x.tx((tx) =>
    tx
      .prepare(
        "UPDATE accounts SET state = 'needs_sign_in' WHERE json_extract(config, '$.connection') IS NOT NULL",
      )
      .run(),
  );
  const faults = () => x.tx((tx) => connectionFaults(tx));
  assert.equal(faults().length, 5);
  assert.deepEqual(faults()[0], {
    ...{ component: `connection:${ids[0] ?? ''}`, title: 'Lists', state: 'needs_sign_in' },
    detail: 'Lists needs you to sign in again. Open Connections.',
  });
  await x.port('connections').tidy();
  assert.deepEqual([openCards(x), notices(x).map((n) => n.body['text'])], [[], ['5 connections need you.']]);
  for (const id of ids) await x.check(id);
  assert.deepEqual(faults(), []);
  assert.deepEqual([openCards(x), notices(x)], [[], []]);
});

test('holds.own_cause, catch_up: a sign-in ends the hold of its own account and goes on from there', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const v = await x.connect('google', x.auth.google, sam, { parts: ['google_mail'] });
  const mail = v.parts?.[0]?.id ?? '';
  x.holds.on.add('owner');
  x.auth.google.end(sam);
  await x.check(v.id).catch(() => undefined);
  assert.ok(x.holds.on.has(mail));
  const before = x.told.filter((y) => y.what === 'catch_up').length;
  const held = Promise.withResolvers<void>();
  x.waits.catchUp = () => held.promise;
  await x.signIn(v.id, x.auth.google, sam);
  assert.deepEqual([...x.holds.on], ['owner']);
  await until('it catches up', () => x.told.filter((y) => y.what === 'catch_up').length === before + 1);
  assert.equal((await x.view(v.id)).reason, 'catching_up');
  // The end of it is told by a change of the row, after what was held has gone on.
  const told = x.events('connection.changed').length;
  held.resolve();
  await until('it has caught up', () => x.events('connection.changed').length > told);
  await x.clock.advance(0);
  assert.equal((await x.view(v.id)).reason, undefined);
});

test('revoked.at_service: access that the owner took back at the service says so', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const v = await x.connect('microsoft', x.auth.microsoft, samAtWork, { space: 'work' });
  x.auth.microsoft.end(samAtWork);
  x.auth.microsoft.refuses = { error: 'invalid_grant', description: 'AADSTS50173: the grant was revoked' };
  await assert.rejects(x.check(v.id));
  assert.deepEqual([(await x.view(v.id)).words, (await x.view(v.id)).reason], ['needs_you', 'revoked']);
  assert.equal(openCards(x).length, 1);
});
