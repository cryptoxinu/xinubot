import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { DateRow, PairingOffer } from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import type { PairingService } from '../../src/gateway/ports.ts';
import { HOST_MS, type HelperLink, connectHelper, helperModule } from '../../src/helper/host-ports.ts';
import { type DaemonModule, type Host, type Running, start } from '../../src/host.ts';
import { FakeHelper, type FakeHelperOptions, type PermissionMap } from '../support/fake-helper.ts';
import { settle } from '../support/fake-clock.ts';
import { NO_LABELS, codeIs, fake, tempStore } from '../support/temp-store.ts';

const DEVICE = 'dev_01JZ0000000000000000000000';
const DAY = 24 * 60 * 60 * 1000;

async function daemon(
  t: TestContext,
  o: { helper?: Partial<FakeHelperOptions>; modules?: DaemonModule[]; wire?: (h: Host) => void } = {},
) {
  const s = tempStore(t);
  const helper = new FakeHelper({ fixtures: {}, ...o.helper });
  let link: HelperLink | null = null;
  let host: Host | null = null;
  let shutdowns = 0;
  const probe: DaemonModule = {
    ...{ name: 'probe', core: false, requires: [] },
    wire: (h) => {
      host = h;
      o.wire?.(h);
    },
  };
  const helperPart = helperModule({
    link: () => {
      assert.ok(link !== null);
      return link;
    },
    shutdown: () => (shutdowns += 1),
    parts: () => running?.health() ?? [],
  });
  let running: Running | null = null;
  running = await start({
    ...{ clock: s.clock, log: s.log },
    entries: [
      { module: helperPart, whenPaused: true },
      { module: probe },
      ...(o.modules ?? []).map((module) => ({ module })),
    ],
    steps: {
      guard: () => undefined,
      helper: async () =>
        void (link = await connectHelper({ transport: helper.transport, clock: s.clock, log: s.log })),
      restore: () => undefined,
      store: () => s.store,
      serve: () => undefined,
    },
  });
  await settle();
  assert.ok(host !== null);
  assert.ok(running !== null);
  return { ...s, helper, host: host as Host, running, shutdowns: () => shutdowns };
}

void test('the identity key is read once, and what it signs checks', async (t) => {
  const { host, helper } = await daemon(t);
  const key = host.port('identity');
  const data = Buffer.from('hello');
  const point = Buffer.from(key.publicKey(), 'base64url');
  assert.equal(point.length, 65);
  const jwk = {
    ...{ kty: 'EC', crv: 'P-256' },
    ...{ x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
  };
  const publicKey = { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' as const };
  assert.ok(verify('sha256', data, publicKey, key.sign(data)));
  assert.equal(helper.calls.filter((c) => c.method === 'system.secret_get').length, 1);
});

void test('before the first unlock the start waits, and never goes on with a blank key', async (t) => {
  const s = tempStore(t);
  let locked = true;
  const helper: FakeHelper = new FakeHelper({
    fixtures: {
      'system.secret_get': () =>
        locked ? { error: 'host_locked' } : { value: helper.secrets.get('daemon.identity') ?? '' },
    },
  });
  let done = false;
  const link = connectHelper({ transport: helper.transport, clock: s.clock, log: s.log });
  void link.then(() => (done = true));
  await s.clock.advance(20_000);
  assert.equal(done, false);
  locked = false;
  await s.clock.advance(5000);
  assert.equal((await link).identity.publicKey().length, 87);

  const blank = new FakeHelper({ fixtures: { 'system.secret_get': { value: '' } } });
  const refused = connectHelper({ transport: blank.transport, clock: s.clock, log: s.log });
  await assert.rejects(refused, codeIs('tool_failed'));
});

void test('secrets: values are carried and never kept, logged or stored', async (t) => {
  const canary = fake('canary-', 40);
  const d = await daemon(t, { helper: { secrets: { 'provider.example': canary } } });
  assert.equal(await d.host.port('secretSource').get('provider.example'), canary);
  await assert.rejects(d.host.port('secretSource').get('site.acc1.password'), codeIs('policy_blocked'));
  await d.host.port('secretCarrier').put('hook.one', `${canary}2`);
  assert.equal(d.helper.secrets.get('hook.one'), `${canary}2`);
  await d.host
    .port('secretCarrier')
    .put('connector.acc1', JSON.stringify({ entry: 'client', value: canary }));
  assert.deepEqual(JSON.parse(d.helper.secrets.get('connector.acc1') ?? ''), { entered: { client: canary } });
  await assert.rejects(
    d.host.port('secretCarrier').put('connector.acc1', canary),
    codeIs('invalid_argument'),
  );
  await assert.rejects(d.host.port('secretCarrier').put('daemon.identity', canary), codeIs('policy_blocked'));
  assert.ok(!d.everything().includes(canary));
});

void test('pairing at the host: the answer is false for a decline, a refusal and a helper that is gone', async (t) => {
  let answer: 'yes' | 'no' | 'locked' = 'yes';
  const d = await daemon(t, {
    helper: {
      fixtures: {
        'system.local_auth': () => {
          if (answer === 'locked') throw new Error('locked');
          return { ok: answer === 'yes' };
        },
      },
    },
  });
  const p = {
    ...{ pairingId: 'attempt-1', request: { body: '{}', signature: 's' }, deviceId: DEVICE },
    ...{ daemonPub: d.host.port('identity').publicKey(), sixDigits: '123456' },
  };
  const host = d.host.port('pairingHost');
  assert.equal(await host.confirm(p), true);
  assert.deepEqual(d.helper.calls.at(-1)?.params, {
    purpose: {
      kind: 'pair',
      pairingId: 'attempt-1',
      request: p.request,
      deviceId: DEVICE,
      daemonPub: p.daemonPub,
    },
  });
  answer = 'no';
  assert.equal(await host.confirm(p), false);
  answer = 'locked';
  assert.equal(await host.confirm(p), false);
  d.helper.exit();
  await settle();
  assert.equal(await host.confirm(p), false);
});

const OFFER: PairingOffer = {
  ...{ v: 1, offerId: 'offer-1', name: 'A Mac', kind: 'mac', signPub: 'AAAA', hostInstalled: false },
  ...{ issuedAt: 1, expiresAt: 2, proof: 'p' },
};
const OWNER = { body: '{}', keyId: 'signer', signature: 's' };

void test('an enrolment is true only when the helper stored it', async (t) => {
  let code: 'bad_signature' | null = null;
  const d = await daemon(t, {
    helper: {
      fixtures: {
        'system.device_enrol': () => {
          if (code !== null) throw new Error(code);
          return { stored: true };
        },
      },
    },
  });
  const host = d.host.port('pairingHost');
  assert.equal(await host.enrol({ deviceId: DEVICE, keyId: 'k', owner: OWNER, offer: OFFER }), true);
  assert.equal(await host.enrol({ deviceId: DEVICE, owner: OWNER, offer: OFFER }), true);
  assert.equal((d.helper.calls.at(-1)?.params as { keyId: string }).keyId, keyIdOf('AAAA'));
  code = 'bad_signature';
  assert.equal(await host.enrol({ deviceId: DEVICE, keyId: 'k2', owner: OWNER, offer: OFFER }), false);
  await host.retire('old', 'new');
  assert.deepEqual(d.helper.calls.at(-1), {
    method: 'system.key_retired',
    params: { keyId: 'old', activates: 'new' },
  });
  await host.forget(DEVICE, ['k']);
  assert.deepEqual(d.helper.calls.at(-1)?.params, { deviceId: DEVICE, keyIds: ['k'] });
});

void test('what the trust feed says reaches the Mac: a refused enrolment is an answer, a lost call is not', async (t) => {
  let code: 'bad_signature' | 'tool_failed' = 'bad_signature';
  const d = await daemon(t, {
    helper: {
      fixtures: {
        'system.device_enrol': () => ({ error: code }),
        // Xinu Host refuses the whole call when it does not know the new key.
        'system.key_retired': (p) =>
          (p as { activates?: string }).activates === 'unknown'
            ? { error: 'approval_mismatch' }
            : { retired: true },
      },
    },
  });
  const tell = d.host.port('hostTrust');
  const last = (n: number): unknown[] => d.helper.calls.slice(-n).map((c) => [c.method, c.params]);
  await tell({ kind: 'grant_revoked', grantId: 'grt_01JZ0000000000000000000000' });
  await tell({ kind: 'device_revoked', deviceId: DEVICE, keyIds: ['k'] });
  await tell({ kind: 'key_retired', keyId: 'old', activates: 'new' });
  assert.deepEqual(last(3), [
    ['system.grant_revoked', { grantId: 'grt_01JZ0000000000000000000000' }],
    ['system.device_revoked', { deviceId: DEVICE, keyIds: ['k'] }],
    ['system.key_retired', { keyId: 'old', activates: 'new' }],
  ]);
  // The old key ends all the same.
  await tell({ kind: 'key_retired', keyId: 'old', activates: 'unknown' });
  assert.deepEqual(last(1), [['system.key_retired', { keyId: 'old' }]]);
  const enrol = { kind: 'device_enrol', deviceId: DEVICE, keyId: 'k', owner: OWNER, offer: OFFER } as const;
  await tell(enrol);
  assert.deepEqual(last(1), [
    ['system.device_enrol', { deviceId: DEVICE, keyId: 'k', owner: OWNER, offer: OFFER }],
  ]);
  code = 'tool_failed';
  await assert.rejects(tell(enrol));
});

void test('a pairing or an enrolment without an answer is unknown and not a no', async (t) => {
  const d = await daemon(t);
  const host = d.host.port('pairingHost');
  const p = {
    ...{ pairingId: 'attempt-1', request: { body: '{}', signature: 's' }, deviceId: DEVICE },
    ...{ daemonPub: d.host.port('identity').publicKey(), sixDigits: '123456' },
  };
  d.helper.drop(2);
  const seen = [
    assert.rejects(host.confirm(p), codeIs('outcome_unknown')),
    assert.rejects(
      host.enrol({ deviceId: DEVICE, keyId: 'k', owner: OWNER, offer: OFFER }),
      codeIs('outcome_unknown'),
    ),
  ];
  await d.clock.advance(120_000);
  await Promise.all(seen);
  const asked = (m: string): number => d.helper.calls.filter((c) => c.method === m).length;
  assert.deepEqual([asked('system.local_auth'), asked('system.device_enrol')], [1, 1]);
  // This settles it, and it may be said again.
  await host.forget(DEVICE, ['k']);
});

void test('the end of an attempt at the daemon is told to the Mac by its name', async (t) => {
  const d = await daemon(t);
  await d.host.port('pairingHost').cancel('attempt-1');
  assert.deepEqual(d.helper.calls.at(-1), {
    method: 'system.pairing_cancel',
    params: { pairingId: 'attempt-1' },
  });
});

void test('what the owner does at the Mac reaches the gateway and the engine', async (t) => {
  const done: string[] = [];
  // One Mac shows several offers: each is an attempt of its own, all with the same device id.
  let shown = 0;
  const pairing: PairingService = {
    begin: () => ({ pairingId: 'code-1', code: 'c', qr: 'q', expiresAt: 5 }),
    reachable: () => Promise.resolve(),
    prove: () => assert.fail('no phone proves anything here'),
    cancel: (id) => void done.push(`cancel ${id}`),
    openOffer: () => {
      const pairingId = `offer-${String(++shown)}`;
      return { pairingId, deviceId: DEVICE, daemonPub: 'p', sixDigits: '000001', expiresAt: 4e12 };
    },
    hostSaidYes: (id, key) => {
      done.push(`yes ${id} ${key ?? '-'}`);
      return Promise.resolve('active');
    },
    answer: ({ signature }) => void done.push(`answer ${signature}`),
    confirmOffer: (id, tag) => {
      done.push(`offer ${id} ${tag ?? 'declined'}`);
      return Promise.resolve(tag === null ? 'declined' : 'active');
    },
  };
  const no = (): never => assert.fail();
  const d = await daemon(t, {
    wire: (h) => {
      h.provide('pairing', pairing);
      h.provide('engine', {
        ...{ notify: no, steer: no, cancel: no, underWay: no, stopsRun: no, stopRunsOf: no, lookAgain: no },
        pause: (by, back) => Promise.resolve(void done.push(`pause ${by} ${back ?? '-'}`)),
        resume: (by) => Promise.resolve(void done.push(`resume ${by}`)),
      });
    },
  });
  const { helper } = d;
  assert.deepEqual(await helper.call('daemon.pairing_begin', {}), {
    ...{ pairingId: 'code-1', code: 'c', qr: 'q', expiresAt: 5 },
  });
  assert.deepEqual(await helper.call('daemon.pairing_confirm', { pairingId: 'code-1', keyId: 'k' }), {
    state: 'active',
  });
  for (let i = 0; i < 3; i++) await helper.call('daemon.pairing_offer', { offer: OFFER });
  await helper.call('daemon.pairing_cancel', { pairingId: 'offer-1' });
  await helper.call('daemon.pairing_answer', { answer: { body: '{}', signature: 'app' } });
  await helper.call('daemon.pairing_confirm', { pairingId: 'offer-2', hostTag: 'tag' });
  await helper.call('daemon.pairing_confirm', { pairingId: 'offer-3' });
  await helper.call('daemon.pairing_cancel', { pairingId: 'code-1' });
  await helper.call('daemon.pause', {});
  await helper.call('daemon.pause', { expectedBackAt: 1000 });
  await helper.call('daemon.resume', {});
  assert.deepEqual(done, [
    ...['yes code-1 k', 'cancel offer-1', 'answer app', 'offer offer-2 tag', 'offer offer-3 declined'],
    ...['cancel code-1', 'pause host -', 'pause host 1000', 'resume host'],
  ]);
  await assert.rejects(helper.call('daemon.device_list', {}), codeIs('unsupported'));
  await assert.rejects(helper.call('daemon.loss_list', {}), codeIs('unsupported'));
});

void test('the status says what is served, whether it is paused, and what waits', async (t) => {
  const d = await daemon(t);
  assert.deepEqual(await d.helper.call('daemon.status', {}), {
    ...{ serving: false, port: 0, paused: false, epoch: 1, counts: {}, atWork: 0 },
    components: [
      { component: 'module.helper', state: 'ok' },
      { component: 'module.probe', state: 'ok' },
    ],
  });
  d.host.port('hostStatus').serving(47615);
  d.store.tx((tx) => tx.prepare("UPDATE meta SET value = '1' WHERE key = 'paused'").run([]));
  const status = await d.helper.call('daemon.status', {});
  assert.deepEqual([status.serving, status.port, status.paused], [true, 47615, true]);
  assert.deepEqual(await d.helper.call('daemon.shutdown', {}), { ok: true });
  await d.clock.advance(1);
  assert.equal(d.shutdowns(), 1);
});

void test('status.backup: Xinu Host hears how the backups, the ledger and a restore are, and no row twice', async (t) => {
  const backups: DaemonModule = {
    ...{ name: 'backup', core: true, requires: [] },
    wire: (h) =>
      h.extend('healthParts', (parts) =>
        parts.also(() => [
          { component: 'backup', state: 'destination_full' },
          { component: 'ledger', state: 'corrupt' },
          { component: 'restore_test', state: 'never' },
          { component: 'restore', state: 'begun' },
        ]),
      ),
  };
  const d = await daemon(t, { modules: [backups] });
  const { components = [] } = await d.helper.call('daemon.status', {});
  assert.deepEqual(
    components.filter((c) => !c.component.startsWith('module.')).map((c) => `${c.component} ${c.state}`),
    ['backup destination_full', 'ledger corrupt', 'restore_test never', 'restore begun'],
  );
});

void test('status.waiting: Xinu Host counts what waits for the owner, as every other client does', async (t) => {
  const d = await daemon(t);
  const threadId = d.thread();
  const about = { threadId, createdBy: 'engine', labels: NO_LABELS } as const;
  const waits = async (): Promise<number> =>
    Object.values((await d.helper.call('daemon.status', {})).counts).reduce<number>(
      (all, n) => all + Number(n),
      0,
    );
  d.store.tx((tx) =>
    tx.putCard({
      ...about,
      ...{ kind: 'notice', body: { code: 'files_changed', text: 'A file was changed.', actions: ['undo'] } },
    }),
  );
  assert.equal(await waits(), 0, 'what can be taken back asks for nothing');
  d.store.tx((tx) =>
    tx.putCard({ ...about, kind: 'question', body: { prompt: 'Which one?', allowFreeText: true } }),
  );
  assert.equal(await waits(), 1);
  d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO proposals (id, kind, target, diff, origin, source, tainted, wanted_count, state, created_at)
         VALUES (?, 'home_edit', 'a file', 'd', 'agent', '{}', 0, 1, 'open', 0)`,
      )
      .run([d.newId('prp')]),
  );
  assert.equal(await waits(), 2, 'no chat shows this one');
});

void test('GET /health gets what only Xinu Host knows', async (t) => {
  const d = await daemon(t, {
    wire: (h) =>
      h.extend('dates', (dates) => {
        dates.register('broken', () => {
          throw new Error('no');
        });
      }),
  });
  const parts = d.host.port('healthParts');
  await settle();
  assert.deepEqual(
    parts.components().map((c) => [c.component, c.state]),
    [
      ['host', 'ok'],
      ['host.awake', 'ok'],
      ['dates.broken', 'not_known'],
    ],
  );
  assert.deepEqual(parts.dates(), []);
});

void test('how the volume of the data is reaches the phone as Xinu Host says it', async (t) => {
  const d = await daemon(t);
  const rows = () => d.host.port('healthParts').components();
  await settle();
  assert.ok(!rows().some((c) => c.component === 'volume'));
  for (const state of ['open', 'locked', 'missing', 'wrong'] as const) {
    d.helper.volume = state;
    await d.clock.advance(HOST_MS);
    for (let i = 0; i < 5; i++) await settle();
    assert.deepEqual(
      rows().filter((c) => c.component === 'volume'),
      [{ component: 'volume', state }],
    );
  }
});

void test('health.reported: what any part reports has a row from the first moment, and only its owner says how it is', async (t) => {
  const say = (h: Host, component: string, state: string): void => {
    h.store.tx((tx) => tx.append({ type: 'health.changed', payload: { component, state } }));
  };
  const early: DaemonModule = {
    ...{ name: 'early', core: true, requires: [] },
    wire(h) {
      h.extend('healthParts', (parts) => {
        parts.also(() => [{ component: 'live', state: 'critical' }], ['live']);
        parts.also(() => [], ['many']);
        parts.also(() => [{ component: 'both', title: 'Both', state: 'degraded' }]);
      });
    },
    reconcile(h) {
      say(h, 'at-start', 'broken');
      return Promise.resolve();
    },
  };
  const d = await daemon(t, { modules: [early] });
  const rows = (): string[] =>
    d.host
      .port('healthParts')
      .components()
      .filter((c) => !['host', 'host.awake'].includes(c.component))
      .map((c) => `${c.title ?? c.component} ${c.state}`);
  assert.deepEqual(rows(), ['live critical', 'Both degraded', 'at-start broken']);
  for (const [name, state] of [
    ['live', 'degraded'],
    ['many/one', 'degraded'],
    ['manyfold', 'degraded'],
    ['both', 'failed'],
    // The worse of two that speak of one thing.
    ['at-start', 'critical'],
    ['at-start', 'ok'],
  ] as const)
    say(d.host, name, state);
  assert.deepEqual(rows(), ['live critical', 'Both degraded', 'at-start broken', 'manyfold degraded']);
  say(d.host, 'manyfold', 'ok');
  assert.deepEqual(rows(), ['live critical', 'Both degraded', 'at-start broken']);
});

void test('another device sees a change of the Mac within minutes, and an unanswered look as unknown', async (t) => {
  const permissions: PermissionMap = { files: 'ok' };
  const d = await daemon(t, { helper: { switches: { files: true }, permissions } });
  const parts = d.host.port('healthParts');
  const pass = async (): Promise<void> => {
    await d.clock.advance(HOST_MS);
    for (let i = 0; i < 5; i++) await settle();
  };
  const state = (): string | undefined =>
    parts.components().find((c) => c.component === 'permission.files')?.state;
  await settle();
  assert.equal(state(), 'ok');
  permissions['files'] = 'missing';
  await pass();
  assert.equal(state(), 'missing');
  d.helper.hang();
  await pass();
  await pass();
  assert.deepEqual(parts.components()[0], { component: 'host', state: 'unknown' });
});

void test('alarm.devices: Xinu Host knows which phones to wake: at the start, and after each change', async (t) => {
  const d = await daemon(t);
  assert.deepEqual(d.helper.alarms, []);
  const enrol = (state: string): void =>
    d.store.tx((tx) => {
      tx.prepare(
        `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities, last_seen_at, created_at)
         VALUES (?, 'p', 'phone', 0, 'enrolled', 'p', 'k', '[]', '[]', 1, 1)
         ON CONFLICT (id) DO UPDATE SET state = ?`,
      ).run([DEVICE, state]);
      const add = tx.prepare(
        `INSERT OR IGNORE INTO push_tokens (device_id, kind, token, environment, topic, push_key, created_at)
         VALUES (?, ?, ?, 'production', 'app', 'k', 1)`,
      );
      add.run([DEVICE, 'alert', 'aa']);
      // Of a picture on the lock screen: no way to say something new.
      add.run([DEVICE, 'live_activity', 'bb']);
    });
  const pass = async (): Promise<void> => {
    await d.clock.advance(HOST_MS);
    for (let i = 0; i < 5; i++) await settle();
  };
  enrol('enrolled');
  await pass();
  assert.deepEqual(d.helper.alarms, [{ token: 'aa', environment: 'production', topic: 'app' }]);
  const told = d.helper.calls.filter((c) => c.method === 'system.alarm_devices').length;
  await pass();
  assert.equal(d.helper.calls.filter((c) => c.method === 'system.alarm_devices').length, told);
  // Another device let it in, and the owner has not said yet that it is theirs.
  const letInBy = (by: string | null): void =>
    d.store.tx((tx) => void tx.prepare('UPDATE devices SET let_in_by = ? WHERE id = ?').run([by, DEVICE]));
  letInBy(DEVICE);
  await pass();
  assert.deepEqual(d.helper.alarms, []);
  letInBy(null);
  await pass();
  assert.equal(d.helper.alarms.length, 1);
  enrol('revoked');
  await pass();
  assert.deepEqual(d.helper.alarms, []);
});

void test('the dates of all sources stand in their order', async (t) => {
  const row = (name: string, at: number): DateRow => ({ kind: 'k', name, at, action: 'Do.' });
  const d = await daemon(t, {
    wire: (h) =>
      h.extend('dates', (dates) => {
        dates.register('one', () => [row('third', 30), row('first', 10)]);
        dates.register('two', () => [row('second', 20)]);
      }),
  });
  const { rows } = d.host.port('dates').read();
  assert.deepEqual(
    rows.map((r) => r.name),
    ['first', 'second', 'third'],
  );
});

void test('dates: one notice 14 days ahead for each date, again when it moves, and a failing source hides no other', async (t) => {
  const rows: DateRow[] = [];
  const d = await daemon(t, {
    wire: (h) =>
      h.extend('dates', (dates) => {
        dates.register('works', () => rows);
        const own = { kind: 'connection', name: 'Has a card of its own', at: 1, action: 'Sign in.' };
        dates.register('quiet', () => [own], { announce: false });
        dates.register('broken', () => {
          throw new Error('no');
        });
      }),
  });
  const thread = d.thread();
  d.store.tx((tx) => tx.prepare("UPDATE threads SET bot = 'primary' WHERE id = ?").run([thread]));
  const texts = (): string[] =>
    d.store.readTx((r) =>
      r
        .prepare("SELECT body FROM cards WHERE kind = 'notice' ORDER BY created_at, id")
        .all()
        .map((c) => (JSON.parse(String(c['body'])) as { text: string }).text),
    );
  // The question to the helper and its answer take more turns than one step of the clock gives.
  const pass = async (days: number): Promise<void> => {
    await d.clock.advance(days * DAY);
    for (let i = 0; i < 5; i++) await settle();
  };
  const first = d.clock.now() + 20 * DAY;
  rows.push({ kind: 'build', name: 'The build of your phone', at: first, action: 'Install a new one.' });
  await pass(5);
  assert.deepEqual(texts(), []);
  await pass(1);
  assert.deepEqual(texts(), ['The build of your phone: the date is in 14 days. Install a new one.']);
  await pass(5);
  assert.equal(texts().length, 1);
  rows[0] = { ...(rows[0] as DateRow), at: d.clock.now() + 15 * DAY };
  await pass(3);
  assert.equal(texts().length, 2);
  const read = d.host.port('dates').read();
  assert.deepEqual([read.rows.map((r) => r.kind), read.notKnown], [['connection', 'build'], ['broken']]);
  assert.throws(() => d.host.port('dates').register('late', () => []), codeIs('conflict'));
});
