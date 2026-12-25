import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelSignIn } from '@xinu/proto';
import { type PlanDoor, type PlanSignIn, registerPlanDoor } from '../../src/models/plan-door.ts';
import { accountId } from '../support/sign-in.ts';
import { doors } from '../support/three-models.ts';
import { SECOND, sign } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const open = async (d: WholeDaemon, door: string, body: Record<string, string | boolean> = {}) =>
  (await d.phone.change('POST', `/models/doors/${door}`, body))['signIn'] as unknown as ModelSignIn;
const at = async (d: WholeDaemon, id: string): Promise<ModelSignIn> =>
  (await doors(d)).signIns.find((s) => s.id === id) ?? assert.fail(id);
const GATEWAY = { label: 'My gateway' };

test('doors.key: a key is handed to Xinu Host and never to a route, works once its list was read, and goes with the sign-in', async (t) => {
  const d = await wholeDaemon(t, [], { signIns: [SECOND] });
  const address = d.server.baseUrl('openai_compatible');
  const made = await open(d, 'address', { ...GATEWAY, address });
  assert.deepEqual([made.state, made.text, made.paid], ['needs_key', 'Waits for its key', 'use']);
  assert.equal(made.keyName, `provider.my-gateway.${made.id}`);
  assert.equal((await at(d, made.id)).state, 'needs_key', 'nothing was handed over');

  d.server.catalogue = 401;
  d.mac.secrets.set(made.keyName, 'a-wrong-key-of-the-test');
  const refused = await at(d, made.id);
  assert.deepEqual([refused.state, refused.text], ['lost', 'The key was refused. Hand over another one']);
  d.server.catalogue = 500;
  assert.equal((await at(d, made.id)).state, 'failed', 'a silent address says nothing about the key');
  d.server.catalogue = 'ok';
  d.mac.secrets.set(made.keyName, 'the-right-key-of-the-test');
  assert.deepEqual([(await at(d, made.id)).state, (await at(d, made.id)).text], ['works', 'Works']);
  assert.equal(d.rows('SELECT state FROM accounts WHERE id = ?', made.id)[0]?.['state'], 'ok');

  await d.phone.change('DELETE', `/models/sign-ins/${made.id}`, {});
  assert.equal(d.mac.secrets.has(made.keyName), false, 'the key is gone from the Mac');
  assert.equal(
    (await doors(d)).signIns.some((s) => s.id === made.id),
    false,
  );
  const said = d
    .rows("SELECT body FROM audit_log WHERE kind = 'sign_in' ORDER BY n")
    .map((r) => JSON.parse(String(r['body'])) as Record<string, unknown>)
    .filter((b) => b['account'] === made.id);
  assert.deepEqual(
    said.map((b) => [b['added'], b['removed']]),
    [
      [true, undefined],
      [undefined, true],
    ],
  );
  assert.equal(d.lines.join('').includes('the-right-key'), false);
});

test('doors.ways: one for each company, and what is asked wrongly makes nothing', async (t) => {
  const d = await wholeDaemon(t, []);
  const { doors: ways, signIns } = await doors(d);
  assert.deepEqual(
    ways.filter((w) => !w.id.endsWith('-plan')).map((w) => [w.id, w.name, w.asks]),
    [
      ['claude-key', 'Claude key', ['key']],
      ['openai-key', 'OpenAI key', ['key']],
      ['google-key', 'Google key', ['key']],
      ['ambient-key', 'Ambient key', ['key', 'address']],
      ['address', 'Another address', ['address', 'name', 'key']],
    ],
  );
  assert.deepEqual(
    signIns.map((s) => [s.id, s.state, s.spaces]),
    [[accountId(''), 'works', ['personal']]],
  );
  for (const [door, body] of [
    ['claude-key', { address: 'https://models.example/v1' }],
    ['claude-key', { withoutKey: true }],
    ['address', { label: 'No address' }],
    ['address', { address: 'https://models.example/v1' }],
    ['address', { ...GATEWAY, address: 'http://models.example/v1' }],
    ['address', { ...GATEWAY, address: 'https://me:secret@models.example/v1' }],
  ] as const)
    await assert.rejects(open(d, door, body), { code: 'invalid_argument' }, door);
  await assert.rejects(open(d, 'nowhere'), { code: 'not_found' });
  assert.equal(d.rows("SELECT id FROM accounts WHERE kind = 'provider'").length, 1);
  // Two keys of one company share its bill, and have names of their own.
  const [one, two] = [await open(d, 'openai-key'), await open(d, 'openai-key')];
  assert.deepEqual([one.label, two.label], ['OpenAI key', 'OpenAI key 2']);
  assert.deepEqual([one.keyName, two.keyName], [`provider.openai.${one.id}`, `provider.openai.${two.id}`]);
});

test('doors.slug: a sign-in never takes over what was signed for another place', async (t) => {
  const d = await wholeDaemon(t, [], { signIns: [SECOND] });
  const address = d.server.baseUrl('openai_compatible');
  const first = await open(d, 'address', { ...GATEWAY, address });
  d.mac.secrets.set(first.keyName ?? '', 'the-key-of-the-first');
  await at(d, first.id);
  const allow = { profile: first.id, spaces: ['personal'], every: true, trainsNot: true };
  await d.phone.change('POST', '/models/allow', allow);
  await sign(d);
  assert.deepEqual((await at(d, first.id)).spaces, ['personal']);
  await d.phone.change('DELETE', `/models/sign-ins/${first.id}`, {});

  const elsewhere = await open(d, 'address', { ...GATEWAY, address: 'https://models.example/v1' });
  assert.match(elsewhere.keyName ?? '', /^provider\.my-gateway-2\./);
  assert.deepEqual(elsewhere.spaces, []);
  const again = await open(d, 'address', { ...GATEWAY, address });
  assert.match(again.keyName ?? '', /^provider\.my-gateway\./, 'the same place may have its name back');
});

test('doors.plan: what the program of a plan says is what the page shows, and no code for signing in is kept', async (t) => {
  let signIn: PlanSignIn = { step: 'signed_out' };
  let program: ReturnType<PlanDoor['program']> = { step: 'ready' };
  let room: ReturnType<PlanDoor['room']> = null;
  const done: string[] = [];
  const act = (what: string, next: PlanSignIn) => (): Promise<void> => {
    done.push(what);
    signIn = next;
    return Promise.resolve();
  };
  const waiting = { verificationUrl: 'https://vendor.example/device', userCode: 'ABCD-1234' };
  const door: PlanDoor = {
    ...{ runtime: 'claude', program: () => program, install: () => undefined, signIn: () => signIn },
    start: act('start', { step: 'waiting', ...waiting }),
    cancel: act('cancel', { step: 'signed_out' }),
    signOut: act('sign_out', { step: 'signed_out' }),
    models: () => [{ id: 'big', efforts: ['low', 'high'], takesImages: true }],
    room: () => room,
    training: { ask: 'Is training off in Claude?', where: 'Settings, then Privacy' },
  };
  const d = await wholeDaemon(t, [], { without: ['claude-plan'], rules: () => registerPlanDoor(door) });
  const made = await open(d, 'claude-plan');
  assert.deepEqual(
    [made.state, made.paid, made.vendorName, made.keyName],
    ['signed_out', 'plan', 'Claude', undefined],
  );
  assert.equal(made.trainingAsk, 'Is training off in Claude?');
  assert.match(made.extraUseAsk ?? '', /paid extra use/);
  const does = async (what: 'start' | 'cancel' | 'sign_out'): Promise<ModelSignIn> =>
    (await d.phone.change('POST', `/models/sign-ins/${made.id}`, { act: what }))[
      'signIn'
    ] as unknown as ModelSignIn;
  const begun = await does('start');
  assert.deepEqual(
    [begun.state, begun.verificationUrl, begun.userCode],
    ['waiting', waiting.verificationUrl, waiting.userCode],
  );
  const kept = d.rows("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%'");
  for (const { name } of kept)
    assert.equal(
      JSON.stringify(d.rows(`SELECT * FROM "${String(name)}"`)).includes(waiting.userCode),
      false,
      String(name),
    );
  assert.equal((await does('cancel')).state, 'signed_out');

  const text = async (): Promise<[string, string]> => {
    const { state, text: words } = await at(d, made.id);
    return [state, words];
  };
  signIn = { step: 'signed_in', plan: 'Max', email: 'm…@example.com' };
  assert.deepEqual(await text(), ['works', 'Signed in']);
  room = { usedPct: 37.6 };
  assert.deepEqual(await text(), ['works', 'Signed in. 62 % left']);
  room = { usedPct: 100, fullAgainAt: d.host.clock.now() + 3_600_000 };
  assert.match((await text()).join(': '), /^limit: At its limit, full again /);
  signIn = { step: 'lost', since: d.host.clock.now() - 3_600_000 };
  assert.match((await text()).join(': '), /^lost: Signed out .+\. Sign in again$/);
  signIn = { step: 'failed', reason: 'the code ran out' };
  assert.deepEqual(await text(), ['failed', 'The sign-in did not work: the code ran out']);
  program = { step: 'installing' };
  assert.deepEqual(await text(), ['getting_ready', 'Getting ready']);
  program = { step: 'ready' };
  await d.phone.change('DELETE', `/models/sign-ins/${made.id}`, {});
  assert.deepEqual(done, ['start', 'cancel', 'sign_out'], 'a sign-in that goes is signed out first');
  assert.deepEqual(
    (await doors(d)).signIns.filter((s) => s.paid === 'plan'),
    [],
  );
});
