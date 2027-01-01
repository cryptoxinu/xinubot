import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Calls, Ended } from '../../src/connections/calls.ts';
import type { Parts } from '../../src/connections/parts.ts';
import { rowOf } from '../../src/connections/rows.ts';
import { Connections, type SignInParts } from '../../src/connections/service.ts';
import type { Credentials } from '../../src/connections/types.ts';
import { AccountWork, WasStopped } from '../../src/connectors/shared/account-work.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { connectionsStart, over } from '../support/connections-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { confirm, setting, stage } from '../support/policy-changes.ts';
import { until } from '../support/model-lab.ts';
import { newSigner } from '../support/signer.ts';

const HOUR = 60 * 60_000;

test('pause.free: a pause from any device answers once nothing of the account runs any more', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const mail = v.parts?.[0]?.id ?? '';
  const [closing, call] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let [isRunning, wasEnded] = [false, false];
  const poll = x.port('connections').use(mail, 'personal', (_, signal) => {
    isRunning = true;
    signal.addEventListener('abort', () => void (wasEnded = true));
    return call.promise;
  });
  await until('it reads', () => isRunning);
  x.waits.stop = () => closing.promise;
  const answered: string[] = [];
  const cli = x.device('A command line');
  const first = x
    .route('POST /accounts/{id}/pause', { params: { id: v.id } }, x.context(cli))
    .then(() => answered.push('first'));
  await until('its calls are ended', () => wasEnded);
  // The row says it at once, and a second request waits for the same end.
  assert.equal((await x.view(v.id)).words, 'paused');
  const second = x
    .route('POST /accounts/{id}/pause', { params: { id: v.id } })
    .then(() => answered.push('second'));
  await x.clock.advance(1);
  assert.deepEqual(answered, []);
  closing.resolve();
  call.resolve();
  await Promise.all([first, second, poll]);
  assert.deepEqual(answered.sort(), ['first', 'second']);
  await x.restart();
  await x.route('POST /accounts/{id}/pause', { params: { id: v.id } });
  await assert.rejects(x.port('connections').use(mail, 'personal', (c) => c.token()));
  assert.ok(x.holds.on.has(v.id));
});

test('stop.calls: when the daemon stops, what runs for an account is ended, and nothing begins after it', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const call = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  const read = x.port('connections').use(v.parts?.[0]?.id ?? '', 'personal', (_, signal) => {
    signals.push(signal);
    return call.promise;
  });
  await until('it reads', () => signals.length === 1);
  await x.restart();
  call.resolve();
  await read;
  assert.deepEqual(
    signals.map((s) => s.aborted),
    [true],
  );

  const calls = new Calls(() => assert.fail('there is nothing to log'));
  calls.end();
  let wasCalled = false;
  const late = calls.run(['an account'], () => {
    wasCalled = true;
    return Promise.resolve();
  });
  await assert.rejects(late, { code: 'paused' });
  assert.equal(wasCalled, false);
});

test('stop.calls: after the stop no credentials are read and no connector is called, also by what was under way', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.add('lists');
  const read = Promise.withResolvers<Credentials>();
  const secret: Credentials = {
    token: () => Promise.resolve('the token'),
    entry: () => 'the key',
    claims: () => null,
  };
  const met: string[] = [];
  const access = {
    credentials: () => {
      met.push('read');
      return read.promise;
    },
  };
  const calls = new Calls(() => assert.fail('there is nothing to log'));
  const port = new Connections(
    { clock: x.clock, store: () => x.f.store } as unknown as Parts,
    { access, calls } as unknown as SignInParts,
  );
  const use = (): Promise<void> =>
    port.use(v.id, 'personal', () => {
      met.push('called');
      return Promise.resolve();
    });
  // This one waits for the Keychain when the stop comes.
  const underWay = assert.rejects(use(), { code: 'paused' });
  await until('the credentials are asked for', () => met.length === 1);
  calls.end();
  read.resolve(secret);
  await underWay;
  assert.deepEqual(met, ['read']);
  await assert.rejects(use(), { code: 'paused' });
  assert.deepEqual(met, ['read']);
});

test('stop.calls: a connector is told of work that was ended before it began as of any that was stopped', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.add('lists');
  const work = new AccountWork({
    ...{ clock: x.clock, store: () => x.f.store ?? assert.fail('it is not open') },
    connections: () => ({
      use: () => Promise.reject(new Ended()),
      reportFailure: () => assert.fail('the service has not failed'),
      noteSync: () => assert.fail('nothing was read'),
    }),
  });
  const a = x.read((r) => rowOf(r, v.id));
  await assert.rejects(
    work.at(a, () => Promise.resolve()),
    WasStopped,
  );
});

test('stop.calls_leave: an account can be used until whoever needs it to stop is done, and no longer than the stop has', async (t) => {
  const { clock } = await connectionsStart(t);
  for (const isDone of [true, false]) {
    const calls = new Calls(() =>
      createLogger({ write: () => undefined, clock, redactor: new PatternRedactor() }),
    );
    const leaving = Promise.withResolvers<void>();
    calls.waitsFor(() => leaving.promise);
    const held = Promise.withResolvers<void>();
    const signals: AbortSignal[] = [];
    const use = calls.run(['an account'], (signal) => {
      signals.push(signal);
      return held.promise;
    });
    const stopped = calls.leave(clock, 6000);
    await clock.advance(5999);
    assert.deepEqual([signals.length, signals[0]?.aborted], [1, false]);
    assert.equal(await calls.run(['an account'], (signal) => Promise.resolve(signal.aborted)), false);
    if (isDone) leaving.resolve();
    else await clock.advance(1);
    await stopped;
    assert.equal(signals[0]?.aborted, true);
    await assert.rejects(
      calls.run(['an account'], () => assert.fail('must not run after leave')),
      Ended,
    );
    held.resolve();
    await use;
  }
});

test('identity.binding: work that was looked at for one account gets nothing of the next', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const mail = v.parts?.[0]?.id ?? '';
  const { binding } = x.read((r) => rowOf(r, v.id));
  const other = { code: 'superseded', details: { reason: 'other_account' } };
  const as = (n: number | undefined, fn: (c: Credentials) => Promise<unknown>) =>
    x.port('connections').use(mail, 'personal', fn, undefined, n);
  const next = () =>
    x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([v.id]));
  assert.notEqual(await as(binding, (c) => c.token()), '');
  await assert.rejects(
    as(binding, async (c) => {
      assert.notEqual(await c.token(), '');
      next();
      return c.token();
    }),
    other,
  );
  let hasBegun = false;
  const begins = as(binding, () => Promise.resolve((hasBegun = true)));
  await assert.rejects(begins, other);
  assert.equal(hasBegun, false);
  // Whoever names none is not asked, as before.
  assert.notEqual(await as(undefined, (c) => c.token()), '');
});

test('pause.resume_signed: only the signature of an approving device ends a pause', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const key = `connection.${v.id}.paused`;
  await assert.rejects(stage(x, setting(false, key)), over);
  await x.route('POST /accounts/{id}/pause', { params: { id: v.id } });
  await assert.rejects(stage(x, setting(true, key)));
  await assert.rejects(stage(x, setting(false, 'connection.acc_00000000000000000000000000.paused')));
  const asked = await stage(x, setting(false, key));
  const [line = '', ...words] = asked.diff.split('\n');
  assert.ok(line.startsWith(`thing_setting ${key}: `) && line.endsWith('-> false (loosens)'), asked.diff);
  assert.match(
    words.join(' '),
    /The account ".+" in Personal is no longer paused\. Your bots may use it again/,
  );
  const stranger = { ...newSigner(x.phone.deviceId) };
  await assert.rejects(confirm(x, asked, {}, stranger));
  assert.equal((await x.view(v.id)).words, 'paused');
  await confirm(x, asked);
  assert.equal((await x.view(v.id)).words, 'working');
  assert.ok(!x.holds.on.has(v.id));
  // The change is over: the row alone holds the flag.
  const items = x.read((r) => r.prepare("SELECT * FROM policy_items WHERE key LIKE 'connection.%'").all());
  assert.deepEqual(items, []);
  await x.route('POST /accounts/{id}/pause', { params: { id: v.id } });
  assert.equal((await x.view(v.id)).words, 'paused');
});

test('pause.meets_everything: a consent under way ends, and a sign-in on a paused row leaves it paused', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const { url } = await x.open(v.id);
  await x.route('POST /accounts/{id}/pause', { params: { id: v.id } });
  await assert.rejects(x.finish(v.id, x.auth.google.consent(url, { as: sam })), over);
  assert.deepEqual(Object.keys(x.keychain.bundle(v.id)?.slots ?? {}), ['1']);
  await x.signIn(v.id, x.auth.google, sam);
  assert.deepEqual(Object.keys(x.keychain.bundle(v.id)?.slots ?? {}), ['2']);
  assert.equal((await x.view(v.id)).words, 'paused');
  await x.resume(v.id);
  assert.equal((await x.check(v.id)).status, 'connected');
});

test('pause.meets_everything: during the proof of a consent, a check and a catch-up nothing late counts', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const calendar = v.parts?.find((p) => p.name === 'Calendar')?.id ?? '';
  const held = Promise.withResolvers<void>();
  x.waits.proof = () => held.promise;
  const late = x.signIn(v.id, x.auth.google, sam);
  const refusedLate = assert.rejects(late, over);
  await until('the code is exchanged', () => x.auth.google.count.exchanges === 2);
  await x.route('POST /accounts/{id}/pause', { params: { id: calendar } });
  held.resolve();
  await refusedLate;
  const after = await x.view(v.id);
  assert.deepEqual(
    after.parts?.map((p) => [p.name, p.words]),
    [
      ['Mail', 'working'],
      ['Calendar', 'paused'],
      ['Files', 'working'],
    ],
  );
  assert.deepEqual(Object.keys(x.keychain.bundle(v.id)?.slots ?? {}), ['1']);
});

test('pause.meets_everything: a renewal that a pause overtook is kept, and the resume needs no sign-in', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('mcp_open', x.auth.mcpOpen, sam);
  const held = Promise.withResolvers<void>();
  x.auth.mcpOpen.beforeRenewal = () => held.promise;
  await x.clock.jump(2 * HOUR);
  const use = x.port('connections').use(v.id, 'personal', (c) => c.token());
  const refusedUse = assert.rejects(use);
  await until('the renewal is under way', () => x.auth.mcpOpen.count.renewals === 1);
  const paused = x.route('POST /accounts/{id}/pause', { params: { id: v.id } });
  held.resolve();
  await Promise.all([paused, refusedUse]);
  await x.job('connections.renew');
  assert.equal(x.auth.mcpOpen.count.renewals, 1);
  await x.resume(v.id);
  assert.equal((await x.check(v.id)).status, 'connected');
});
