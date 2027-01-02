import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DeviceKind, JsonObject, RouteId } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { mount } from '../../src/routes.ts';
import { putCard } from '../support/cards.ts';
import { paired } from '../support/paired.ts';
import { ALL, sample, sampleBody } from '../support/routes.ts';
import { Refused, type ScriptedDevice } from '../support/scripted-client.ts';

/** The table of L02, written out once more: what a command line may do beside reading. */
const CLI: RouteId[] = [
  ...([
    'POST /threads',
    'POST /threads/{id}/reset',
    'POST /threads/{id}/messages',
    'POST /runs/{id}/steer',
  ] as const),
  ...(['POST /runs/{id}/cancel', 'POST /cards/{id}/seen', 'POST /cards/{id}/answer'] as const),
  ...([
    'POST /actions/{id}/decision',
    'POST /grants/{id}/revoke',
    'POST /folders/{id}/close',
    'POST /pause',
  ] as const),
  ...([
    'POST /accounts/{id}/pause',
    'DELETE /accounts/{id}/code-source',
    'POST /devices/{id}/revoke',
    'POST /devices/{id}/stop',
    'POST /devices/{id}/drop-approval',
    'POST /nodes/{id}/end',
  ] as const),
  ...([
    'POST /policy/pending/{id}/decline',
    'POST /mandates/{id}/shrink',
    'POST /mandates/{id}/stop',
  ] as const),
  ...(['POST /blobs', 'POST /blobs/parts', 'POST /blobs/join', 'WS /stream', 'POST /sync/ledger'] as const),
  ...(['POST /backup/run', 'POST /backup/test', 'POST /health-days/off'] as const),
  // A look at a shared bot, and the wish for it, which the owner signs in an app.
  ...(['POST /shared-bots/preview', 'POST /shared-bots'] as const),
  // Taking back that the phone may say where it is, which gives nothing away (R-589).
  ...(['DELETE /owner-place'] as const),
  // The plans that the owner pays: the programs of the vendors, and signing in and out there (R-579).
  ...(['POST /runtime/install/{runtime}', 'POST /models/doors/{id}', 'POST /models/sign-ins/{id}'] as const),
  // Keeping a bot to a plan, and making it sparing. All else of it is refused by the route itself (R-736).
  ...(['POST /models/agent'] as const),
];
const allowed = (kind: DeviceKind, id: RouteId, method: string): boolean => {
  if (kind === 'node' || id === 'WS /node') return kind === 'node' && id === 'WS /node';
  // Only the device that signed for an export sees it, and a command line has no key to sign with.
  if (kind === 'cli' && id.includes(' /exports')) return false;
  // Nor is it told a number from Apple Health (R-642).
  if (kind === 'cli' && id === 'GET /health-days') return false;
  if (kind === 'cli' && id === 'GET /text-orders') return false;
  // A whole copy goes to a device that keeps it for its owner.
  if (kind === 'cli' && id.includes(' /backup/relay')) return false;
  // Reading, but only a device with a key of its own opens it.
  if (/^GET \/vault\/(keys|locks|items\/\{id\}\/(envelope|words))$/.test(id)) return kind !== 'cli';
  // The page where the owner signs in to their plan, which only an app opens.
  if (id === 'GET /secrets/once/{id}') return kind !== 'cli';
  return kind !== 'cli' || method === 'GET' || CLI.includes(id);
};

test('permissions.table: every route against every kind of device', async (t) => {
  const { g, clients, add, phone } = await paired(t);
  const node = clients.device('node');
  node.id = 'dev_00000000000000000000000NDE';
  node.epoch = 1;
  node.daemonPub = g.identity.publicKey;
  g.host.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
         last_seen_at, created_at) VALUES (?, 'A node', 'node', 0, 'enrolled', ?, ?, '[]', '[]', 0, 0)`,
    ).run([node.id, node.sign.publicKey, node.sign.keyId]);
  });
  const devices: ScriptedDevice[] = [phone, await add('mac'), await add('cli'), node];
  for (const { id, route, path } of ALL.filter((r) => r.route.auth !== 'none')) {
    for (const device of devices) {
      let answer: { status: number; code: unknown; message: unknown };
      if (route.method === 'WS') {
        answer = await device.connect({ path }).then(
          () => ({ status: 101, code: undefined, message: undefined }),
          (e: unknown) => {
            if (!(e instanceof Refused)) throw e;
            return { status: e.answer.status, code: e.code, message: e.answer.body['message'] };
          },
        );
      } else {
        // An empty body: past the permission it is refused for its form.
        const { status, body, signed } = await device.raw(
          route.method,
          path,
          route.method === 'GET' ? null : {},
        );
        assert.equal(signed, true, id);
        answer = { status, code: body['code'], message: body['message'] };
      }
      const refused = answer.code === 'policy_blocked' && String(answer.message).includes('of the kind');
      assert.equal(
        !refused,
        allowed(device.kind, id, route.method),
        `${device.kind} ${id} ${JSON.stringify(answer)}`,
      );
    }
  }
});

test('permissions.table: a command line answers questions and notices only, and hands in no ledger', async (t) => {
  const { g, add } = await paired(t, { ledger: true });
  const cli = await add('cli');
  const id = putCard(g, g.thread(), { kind: 'approval', body: sample('ApprovalCard') });
  await assert.rejects(cli.answer(id, { action: 'check_again' }), { code: 'policy_blocked' });
  const entry = { kind: 'purge', id: 'tmb', refs: [], proof: { keyId: '', sig: '' } };
  await assert.rejects(cli.call('POST', '/sync/ledger', { entries: [entry] }), { code: 'policy_blocked' });
  assert.deepEqual(await cli.call('POST', '/sync/ledger', { entries: [] }), { applied: [], open: [] });
});

/** What the gateway serves itself. */
const GATEWAYS: readonly RouteId[] = ['POST /resume', 'PUT /link/relay', 'PUT /owner-place'];
/** What they do with a right signature has tests of its own: `gateway/pairing` and `vault-screens`. */
const TESTED: readonly RouteId[] = [
  ...(['POST /devices/enrol', 'POST /vault/setup', 'POST /vault/device', 'POST /vault/rekey'] as const),
  ...(['POST /vault/show'] as const),
  'POST /vault/items/{id}/choice',
];

test('approval_key.k_routes: every route marked K asks for the right signature', async (t) => {
  const done: string[] = [];
  const own = ALL.filter(
    ({ route }) => route.approvalKey?.some((k) => !['approval', 'grant', 'mandate'].includes(k)) === true,
  );
  const { g, phone, add } = await paired(t, {
    wire: () => {
      for (const { id } of own) {
        if (GATEWAYS.includes(id) || TESTED.includes(id)) continue;
        mount(id, {
          handle: (_t, _q, c) => {
            done.push(`${id} ${c.signed?.kind ?? 'unsigned'}`);
            return { status: 200, response: {} };
          },
        });
      }
    },
  });
  const cli = await add('cli');
  // The decision and mandate routes use only approval, grant or mandate. All other K routes are tried here.
  assert.equal(own.length, 39);
  assert.deepEqual(
    ALL.filter((entry) => (entry.route.approvalKey?.length ?? 0) > 0 && !own.includes(entry))
      .map(({ id }) => id)
      .sort(),
    ['POST /actions/{id}/decision', 'POST /mandates/confirm'],
  );
  let op = 0;
  for (const { id, route, path } of own) {
    const byName = ['POST /devices/enrol', 'POST /lock/pin'];
    const field = byName.includes(id) ? 'owner' : 'authority';
    const [kind = 'resume'] = route.approvalKey ?? [];
    const call = async (signed: unknown, from = phone): Promise<unknown> => {
      const body: JsonObject = { ...sampleBody(id), clientOpId: `op-${kind}-${op++}` };
      delete body[field];
      // The PIN of before and the recovery key stand for a signature.
      for (const other of ['old', 'recoveryKey']) delete body[other];
      if (signed !== undefined) body[field] = signed as JsonObject;
      const answer = await from.raw(route.method, path, body);
      return answer.status < 400 ? 'done' : answer.body['code'];
    };
    const fields = SIGNED[kind] ?? {};
    const right = { kind: kind as 'resume', ...fields };
    // These two take a choice without a signature as well.
    if (!['POST /proposals/{id}/resolve', 'POST /vault/items/{id}/choice'].includes(id))
      assert.equal(await call(undefined), 'needs_approval', id);
    const other =
      kind === 'purge' ? { kind: 'resume' as const } : { kind: 'purge' as const, refs: ['fct_1'] };
    assert.equal(await call(phone.own(other)), 'approval_mismatch', id);
    assert.equal(await call(phone.own(right, phone.sign)), 'bad_signature', id);
    assert.equal(await call(phone.own(right, newKey())), 'bad_signature', id);
    assert.equal(await call(phone.own({ ...right, epoch: 0 })), 'stale_epoch', id);
    assert.equal(await call(phone.own({ ...right, expiresAt: g.clock.now() })), 'approval_expired', id);
    assert.equal(await call(phone.own({ ...right, deviceId: cli.id })), 'approval_mismatch', id);
    const good = phone.own(right);
    assert.equal(
      await call({ ...good, body: good.body.replace('"v":1', '"v": 1') }),
      'approval_mismatch',
      id,
    );
    assert.equal(await call(good, cli), 'policy_blocked', id);
    if (TESTED.includes(id)) continue;
    assert.equal(await call(good), 'done', id);
    assert.equal(await call(good), 'conflict', `${id}: a used nonce`);
  }
  assert.equal(done.length, own.length - TESTED.length - GATEWAYS.length);
  assert.ok(done.every((d) => !d.endsWith('unsigned')));
  // Used up for good, a restart included.
  const again = phone.own({ kind: 'resume' });
  await phone.change('POST', '/resume', { authority: again as unknown as JsonObject });
  await g.restart();
  const repeated = phone.change('POST', '/resume', { authority: again as unknown as JsonObject });
  await assert.rejects(repeated, { code: 'conflict' });
});

const SIGNED: Record<string, JsonObject> = {
  lock: { rev: 0, isOn: true, idleMinutes: 15, pausesStanding: false },
  pin: { purpose: 'off' },
  policy: { pendingId: 'pol_1', diffDigest: 'ab', policyVersion: 1 },
  limit: { limit: 'day', ceilingMicro: 1 },
  proposal: { proposalId: 'prp_1', diffDigest: 'ab', confirmReplace: false },
  automation: { purpose: 'enable', items: [] },
  purge: { refs: ['fct_1'] },
  resume: {},
  restart: { expectedBackAt: 1 },
  house_remove: {},
  house_no_heat: { part: 'prt_1', name: 'Kettle' },
  house_network: { mark: 'm', at: 1 },
  plan_leave: { account: 'acc_01JZ0000000000000000000000', work: { kind: 'all' }, turnsPerDay: 20 },
  house_act: { part: 'prt_1', name: 'Front door', ability: 'lock', value: 'unlocked', at: 1 },
  house_choice: { part: 'prt_1', name: 'Front door', choice: 'always' },
  house_camera: { part: 'prt_1', name: 'Porch', on: true },
  house_camera_sound: { part: 'prt_1', name: 'Porch', on: true },
  link_relay: { url: 'https://relay.example/', billDay: 14 },
  health_kinds: { revision: 1, kinds: ['steps'] },
  owner_place: {},
  site_fill: {
    ...{
      account: 'acc_1',
      address: 'https://site.example/login',
      attempt: 'try-1',
      token: 'ab',
      keep: false,
    },
  },
  code_source: { account: 'acc_1', source: 'acc_2', sender: 'codes@site.example' },
  takeover: {
    ...{ computer: 'cmp_browser_personal', takeId: 'take-1', gen: 0, resumeHash: 'ab', force: false },
    ...{ scope: 'full', record: false },
  },
  export: { space: 'work', recipients: { key: `age1${'q'.repeat(58)}` } },
  phone_line: {
    sheet: {
      ...{ service: { accountId: 'acc_1', generation: 1 }, provider: 'telnyx', number: '+13125550167' },
      ...{ opening: 'Hi, this is Robin.', monthMicro: 1 },
    },
  },
  answering: {
    sheet: {
      ...{
        service: { accountId: 'acc_1', generation: 1 },
        name: 'Robin Lark',
        greeting: 'Hi, this is Robin.',
      },
      callback: { number: '+13125550167', provedAt: 0 },
      ...{ mostSeconds: 300, mostMicro: 1, monthMicro: 1 },
    },
  },
  call: {
    sheet: {
      ...{ actionId: 'act_1', service: { accountId: 'acc_1', generation: 1 }, business: 'Fennel Kitchen' },
      ...{ number: '+12125550142', country: 'US', about: 'table' },
      facts: { page: 'https://www.example.com/', line: 'landline', country: 'US', calledSidePays: false },
      ...{ callback: { number: '+13125550167', provedAt: 0 }, opening: 'Hello.', asks: 'A table.' },
      ...{ tells: [], mayAgree: [], hours: { zone: 'America/New_York', open: [], said: 'Always' } },
      ...{ mostSeconds: 60, mostMicro: 1, until: 1 },
    },
  },
  resolve: { actionId: 'act_1', outcome: 'confirmed' },
  vault_setup: { ownerPub: 'x', wraps: [] },
  vault_choice: { item: 'itm_1', version: 1, count: 1, choice: 'ask', places: [], everyBot: true, bots: [] },
  vault_device: { ownerPub: 'x', forDevice: 'dev_1', vaultPub: 'x', wrap: 'x', proof: 'x' },
  vault_rekey: { ownerPub: 'x', wraps: [], items: 0, former: 'x', digest: 'x' },
  vault_show: { items: 1, digest: 'x' },
  release: { version: '1.1.0', commit: 'ab'.repeat(20), digest: 'ab'.repeat(32) },
  rollback: { version: '1.0.0' },
  hosted_notice: { version: 1, textDigest: 'ab'.repeat(32), daemonKeyHash: 'x', host: 'Somebody' },
  retire: { choice: 'discard' },
  restore: { step: 'open', set: 'a-set', fingerprint: 'ab', without: 0 },
  device: {
    ...{ offerId: 'o', offerIssuedAt: 0, offerExpiresAt: 1, name: 'A Mac', deviceKind: 'mac', signPub: 'x' },
    hostInstalled: false,
  },
};
