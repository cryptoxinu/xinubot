import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { ModelSignIn, SetupAnswer } from '@xinu/proto';
import {
  type PlanDoor,
  type PlanModel,
  type PlanSignIn,
  registerPlanDoor,
} from '../../src/models/plan-door.ts';
import { itemsInForce } from '../../src/policy/signed-items.ts';
import { claudePlanModule } from '../../src/runtime/claude-plan/module.ts';
import { contextPolicy } from '../../src/runtime/provider-check.ts';
import type { AnsweredBy } from '../../src/store/messages.ts';
import { NONE } from '../../src/tools/labels.ts';
import { GOOD_CODE, askedOf, claudeProgram } from '../support/claude-program.ts';
import { until } from '../support/engine-start.ts';
import { PlanProbe, type Step, answers, resultOk } from '../support/plan-daemon.ts';
import { accountId } from '../support/sign-in.ts';
import { letIn, pairAtHost } from '../support/strangers.ts';
import { ITS_ID, doors, picker, threeModels } from '../support/three-models.ts';
import { SECOND, fixed, lines, main, says, sign } from '../support/two-models.ts';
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
  await until('the key is gone from the Mac', () => !d.mac.secrets.has(made.keyName ?? ''));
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

test('doors.handed: the key that a device hands over is tried first, and says at once what became of it', async (t) => {
  const d = await wholeDaemon(t, [], { signIns: [SECOND] });
  const address = d.server.baseUrl('openai_compatible');
  const { id, keyName = '' } = await open(d, 'address', { ...GATEWAY, address });
  const hand = (value: string) => d.phone.change('POST', `/secrets/${keyName}`, { value });

  d.server.catalogue = 401;
  await assert.rejects(hand('refused-from-the-start'), { code: 'provider_auth' });
  assert.equal(d.mac.secrets.has(keyName), false);
  assert.equal((await at(d, id)).state, 'needs_key');

  // Its company shows a key only once, so the first one is kept, and nobody says that it works.
  d.server.catalogue = 500;
  await hand('kept-although-untried');
  assert.equal(d.mac.secrets.get(keyName), 'kept-although-untried');
  assert.deepEqual(
    [(await at(d, id)).state, (await at(d, id)).text],
    ['failed', 'Its address does not answer'],
  );

  d.server.catalogue = 'ok';
  await hand('the-good-one');
  assert.deepEqual([(await at(d, id)).state, (await at(d, id)).text], ['works', 'Works']);
  d.server.catalogue = 401;
  await assert.rejects(hand('a-worse-one'), { code: 'provider_auth' });
  assert.equal(d.mac.secrets.get(keyName), 'the-good-one');
  assert.equal((await at(d, id)).state, 'works');
  assert.doesNotMatch(d.lines.join(''), /refused-from-the-start|kept-although|a-worse-one/);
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
  // Every table, those too that only the store reads. The daemon keeps its own file locked.
  const copy = join(d.root, 'copy-of-the-test.db');
  await d.store.snapshotInto(copy);
  const db = new DatabaseSync(copy, { readOnly: true });
  const kept = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%'")
    .all();
  assert.ok(kept.length > 20);
  for (const { name } of kept) {
    const all = JSON.stringify(db.prepare(`SELECT * FROM "${String(name)}"`).all());
    assert.equal(all.includes(waiting.userCode), false, String(name));
  }
  db.close();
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
  await until('its program signs out', () => done.length === 3);
  assert.deepEqual(done, ['start', 'cancel', 'sign_out']);
  assert.deepEqual(
    (await doors(d)).signIns.filter((s) => s.paid === 'plan'),
    [],
  );
});

/** The program of a plan, whose word on the sign-in the test sets. It is asked for nothing else. */
class Program {
  readonly done: string[] = [];
  readonly signIns = new Map<string, PlanSignIn>();
  models: PlanModel[] = [];
  /** It cannot sign out. */
  isStuck = false;

  with = { without: ['claude-plan'], rules: () => registerPlanDoor(this.#door()) };
  #door(): PlanDoor {
    const act = (what: string, id: string, next: PlanSignIn): Promise<void> => {
      this.done.push(`${what} ${id}`);
      if (this.isStuck) return Promise.reject(new Error('it does not answer'));
      this.signIns.set(id, next);
      return Promise.resolve();
    };
    return {
      ...{ runtime: 'claude', program: () => ({ step: 'ready' }), install: () => undefined },
      signIn: (id) => this.signIns.get(id) ?? { step: 'signed_out' },
      start: (id) => act('start', id, { step: 'waiting', verificationUrl: 'https://vendor.example/device' }),
      cancel: (id) => act('cancel', id, { step: 'signed_out' }),
      signOut: (id) => act('sign_out', id, { step: 'signed_out' }),
      ...{ models: () => this.models, room: () => null, training: { ask: '', where: '' } },
    };
  }
}
const plans = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT id, config FROM accounts WHERE kind = 'provider' ORDER BY id")
    .flatMap((r) => (String(r['config']).includes('plan_login') ? [String(r['id'])] : []));

test('doors.once: a repeat, a second tap, two taps at once and a crash in the middle make one account of a plan', async (t) => {
  const program = new Program();
  let d = await wholeDaemon(t, [], program.with);
  const same = { clientOpId: 'the-same-tap' };
  const first = await open(d, 'claude-plan', same);
  assert.equal(
    (await open(d, 'claude-plan', same)).id,
    first.id,
    'the answer got lost, and it is asked again',
  );
  const taps = await Promise.all([open(d, 'claude-plan'), open(d, 'claude-plan')]);
  assert.deepEqual(
    taps.map((x) => x.id),
    [first.id, first.id],
  );
  const mac = await letIn(d, d.phone);
  // It is not known to be the owner's. One that was paired at the Mac itself waits for nothing.
  await assert.rejects(mac.change('POST', '/models/doors/claude-plan', {}), { code: 'policy_blocked' });
  const other = await pairAtHost(d);
  await Promise.all([open(d, 'claude-plan'), other.change('POST', '/models/doors/claude-plan', {})]);
  assert.deepEqual(plans(d), [first.id], 'two devices at once');
  // The daemon ends between the account and the sign-in, and the owner taps once more.
  await d.stop();
  d = await wholeDaemon(t, [], { ...program.with, root: d.root });
  assert.equal((await open(d, 'claude-plan')).id, first.id);
  await d.phone.change('POST', `/models/sign-ins/${first.id}`, { act: 'start' });
  assert.deepEqual(
    [(await open(d, 'claude-plan')).state, plans(d)],
    ['waiting', [first.id]],
    'the page of a sign-in that waits comes back',
  );
  program.signIns.set(first.id, { step: 'failed', reason: 'the code ran out' });
  assert.equal((await open(d, 'claude-plan')).id, first.id);

  // Somebody is signed in there, so the next one is another account.
  for (const step of [{ step: 'signed_in' }, { step: 'lost', since: 0 }] as const) {
    program.signIns.set(first.id, step);
    const other = await open(d, 'claude-plan');
    assert.notEqual(other.id, first.id, step.step);
    assert.equal(other.label, 'Claude plan 2');
    await d.phone.change('DELETE', `/models/sign-ins/${other.id}`, {});
  }
  await until('the others are gone', () => plans(d).length === 1);
});

test('doors.end: a plan that is taken away is signed out whatever its program said last, and until that has worked', async (t) => {
  const program = new Program();
  let d = await wholeDaemon(t, [], program.with);
  const steps: PlanSignIn[] = [
    { step: 'signed_out' },
    { step: 'signed_in' },
    { step: 'waiting' },
    { step: 'lost', since: 0 },
    { step: 'failed', reason: 'no' },
  ];
  // Whichever route is asked, it is the same way out.
  for (const route of ['/models/sign-ins', '/accounts'])
    for (const step of steps) {
      const { id } = await open(d, 'claude-plan');
      program.signIns.set(id, step);
      program.done.length = 0;
      await d.phone.change('DELETE', `${route}/${id}`, {});
      assert.equal(
        (await doors(d)).signIns.some((x) => x.id === id),
        false,
        'it is gone for the owner at once',
      );
      await until(`${route} ${step.step}`, () => plans(d).length === 0);
      assert.deepEqual(program.done, [`sign_out ${id}`], step.step);
    }

  // The program does not answer, then the daemon ends. After the next start it is signed out all the same.
  const { id } = await open(d, 'claude-plan');
  program.signIns.set(id, { step: 'signed_in' });
  program.done.length = 0;
  program.isStuck = true;
  await d.phone.change('DELETE', `/models/sign-ins/${id}`, {});
  await until('the first try', () => program.done.length === 1);
  await assert.rejects(d.phone.change('DELETE', `/models/sign-ins/${id}`, {}), { code: 'not_found' });
  assert.deepEqual(plans(d), [id], 'the row stays until nothing of the account is left');
  await d.stop();
  program.isStuck = false;
  d = await wholeDaemon(t, [], { ...program.with, root: d.root });
  // Its turn to begin comes within the first minute, or as soon as somebody opens the page.
  await d.host.need('connections');
  await until('it goes on after a start', () => plans(d).length === 0);
  assert.deepEqual(program.signIns.get(id), { step: 'signed_out' });
});

test('doors.key_end: a key that was refused goes from the Mac too, and one that another sign-in uses stays', async (t) => {
  const d = await wholeDaemon(t, [], { signIns: [SECOND] });
  const address = d.server.baseUrl('openai_compatible');
  const [one, two] = [
    await open(d, 'address', { ...GATEWAY, address }),
    await open(d, 'address', { label: 'My gateway 2', address }),
  ];
  d.server.catalogue = 401;
  const name = one.keyName ?? '';
  d.mac.secrets.set(name, 'a-refused-key-of-the-test');
  assert.equal((await at(d, one.id)).state, 'lost');
  d.store.tx((x) =>
    x
      .prepare("UPDATE accounts SET config = json_set(config, '$.provider.keyName', ?) WHERE id = ?")
      .run([name, two.id]),
  );
  const isThere = (id: string): boolean => d.rows('SELECT 1 FROM accounts WHERE id = ?', id).length > 0;
  await d.phone.change('DELETE', `/models/sign-ins/${two.id}`, {});
  await until('the second is gone', () => !isThere(two.id));
  assert.equal(d.mac.secrets.has(name), true);
  await d.phone.change('DELETE', `/models/sign-ins/${one.id}`, {});
  await until('the first is gone', () => !isThere(one.id));
  assert.equal(d.mac.secrets.has(name), false);
});

test('doors.settings: the daemon writes the settings of a plan, and a request that brings any is refused', async (t) => {
  const d = await wholeDaemon(t, [], new Program().with);
  for (const body of [
    { address: 'https://models.example/v1' },
    { withoutKey: true },
    { key: 'a-key-of-the-test' },
    { token: 'a-token-of-the-test' },
  ])
    await assert.rejects(open(d, 'claude-plan', body), {
      code: 'invalid_argument',
    });
  assert.deepEqual(plans(d), []);
  const { id } = await open(d, 'claude-plan');
  const [row] = d.rows('SELECT config FROM accounts WHERE id = ?', id);
  assert.deepEqual(JSON.parse(String(row?.['config'])), {
    provider: { slug: 'anthropic', kind: 'plan_login', runtime: 'claude' },
  });
});

test('doors.two_plans: what the owner signs of one account of a plan says nothing of another, and stays as it was', async (t) => {
  const program = new Program();
  const d = await wholeDaemon(t, [], program.with);
  const signFor = async (): Promise<string> => {
    const { id } = await open(d, 'claude-plan');
    program.signIns.set(id, { step: 'signed_in' });
    const yes = { profile: id, spaces: ['personal'], every: true, trainsNot: true, noExtraUse: true };
    await d.phone.change('POST', '/models/allow', yes);
    await sign(d);
    return id;
  };
  const said = (): unknown[] =>
    d.store.readTx((r) =>
      itemsInForce(r, 'provider_entry').flatMap(({ value }) => {
        const { billing } = value as { billing?: { account: string } };
        return billing === undefined ? [] : [billing.account];
      }),
    );
  const first = await signFor();
  assert.deepEqual(said(), [first]);
  const second = await signFor();
  assert.deepEqual(new Set(said()), new Set([first, second]));
  // One that comes after an account that is gone takes over nothing that was signed for that one.
  await d.phone.change('DELETE', `/models/sign-ins/${first}`, {});
  await until('it is gone', () => plans(d).length === 1);
  const third = await open(d, 'claude-plan');
  assert.deepEqual(third.spaces, []);
});

test('doors.unsigned: a plan with somebody signed in answers nothing before the owner has signed its entry', async (t) => {
  const program = new Program();
  const model = { efforts: [], takesImages: false, contextTokens: 200_000, maxOutputTokens: 16_000 };
  program.models = [
    { ...model, id: 'big' },
    { ...model, id: 'refused', notInPlan: true },
  ];
  const d = await wholeDaemon(t, [], program.with);
  await d.host.need('bots');
  const { id } = await open(d, 'claude-plan');
  const shown = async () => {
    const { groups } = await picker(d, 'scope=everyone&space=personal');
    const own = groups.flatMap((g) => g.models).filter((m) => m.ref.profile === id);
    return new Map(own.map((m) => [m.ref.model, m]));
  };
  const allowed = async (): Promise<string[]> => {
    const refs = [...(await shown()).values()].map((m) => m.ref);
    return d.host
      .port('allowedChain')(refs, contextPolicy(NONE, 'personal'))
      .map((r) => r.model);
  };
  assert.deepEqual((await at(d, id)).spaces, []);
  program.signIns.set(id, { step: 'signed_in' });
  assert.deepEqual((await shown()).get('big')?.not, { text: 'Personal may not use it yet', help: 'allow' });
  assert.deepEqual(await allowed(), []);

  const yes = { profile: id, spaces: ['personal'], every: true, trainsNot: true, noExtraUse: true };
  await d.phone.change('POST', '/models/allow', yes);
  assert.deepEqual(await allowed(), [], 'what is only asked for holds nothing');
  await sign(d);
  assert.deepEqual((await at(d, id)).spaces, ['personal']);
  assert.equal((await allowed()).includes('big'), true);
  const after = await shown();
  assert.equal(after.get('big')?.not, undefined);
  assert.deepEqual(after.get('refused')?.not, { text: 'Not in your plan' });
  assert.equal((await at(d, id)).models, 1, 'what the plan does not hold is not counted');
  const [skipped] = d.host
    .port('modelControl')
    .choices([after.get('refused')?.ref ?? assert.fail()], contextPolicy(NONE, 'personal'));
  assert.equal(skipped?.skipped?.why, 'model', 'nothing takes it');

  // Signed, and nobody signed in: it is as closed as the other way round.
  const why = (): string | undefined =>
    d.host
      .port('modelControl')
      .choices([after.get('big')?.ref ?? assert.fail()], contextPolicy(NONE, 'personal'))[0]?.skipped?.why;
  assert.equal(why(), undefined);
  for (const step of ['signed_out', 'waiting'] as const) {
    program.signIns.set(id, { step });
    assert.equal(why(), 'auth', step);
    assert.deepEqual((await shown()).get('big')?.not, { text: 'Needs you to sign in', help: 'sign_in' });
  }
  // A restore marks every account as signed out. Once somebody has signed in again, the program is believed.
  d.store.tx((x) => x.prepare("UPDATE accounts SET state = 'needs_sign_in' WHERE id = ?").run([id]));
  program.signIns.set(id, { step: 'signed_in' });
  assert.equal(why(), undefined);
});

test('doors.set_up: a sign-in that is allowed whole finishes the row "Who thinks for your bots", without any role', async (t) => {
  const d = await threeModels(t, []);
  const row = async () => {
    const { rows } = (await d.phone.call('GET', '/setup')) as unknown as SetupAnswer;
    return rows.find((r) => r.name === 'model_key');
  };
  const work = { profile: ITS_ID, spaces: ['work'], every: true };
  assert.equal((await row())?.state, 'done');
  await d.phone.change('POST', '/models/allow', work);
  await sign(d);
  // Nobody has said that it does not train on what it is sent, so nothing of work goes there.
  assert.deepEqual(await row(), {
    ...{ name: 'model_key', state: 'next' },
    reason: 'No model may answer in work yet.',
  });
  await d.phone.change('POST', '/models/allow', { ...work, trainsNot: true });
  await sign(d);
  assert.equal((await row())?.state, 'done');
});

test('doors.whole: a plan beside a key of its company, from its first tap to its end', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'xinu-doors-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const loginDir = (profile: string): string => join(base, 'login', profile);
  const isFull: Step = () =>
    Promise.resolve([
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', resetsAt: d.host.clock.now() + 3_600_000 },
      },
      resultOk(),
    ]);
  const isSilent: Step = () => new Promise(() => undefined);
  const transport = new PlanProbe([answers('From the plan.'), isFull, isSilent]);
  // A sign-in that was made after the copy of an update, and has no account after the way back.
  const lost = loginDir('acc_00000000000000000000000009');
  mkdirSync(lost, { recursive: true });
  const key = ['From the key.', 'Again.', 'Still here.'].map((x) => says('fake', x));
  const d: WholeDaemon = await wholeDaemon(t, key, {
    signIns: [{ ...SECOND, slug: 'anthropic', wire: 'anthropic', label: 'Claude key' }],
    swap: (m) =>
      m.name === 'claude-plan'
        ? claudePlanModule({
            ...{ transport, executable: claudeProgram(base) },
            ...{ loginRoot: join(base, 'login'), workDir: () => join(base, 'work') },
          })
        : m,
  });
  await d.host.need('bots');
  await d.host.need('claude-plan');
  await until('the folder without an account is gone', () => !existsSync(lost));
  const talk = await d.thread();
  const last = (): string =>
    String(d.rows("SELECT blocks FROM messages WHERE role = 'bot'").at(-1)?.['blocks']);
  const lanes = (): unknown[] => d.rows('SELECT lane FROM runs ORDER BY id').map((x) => x['lane']);
  const not = async () => {
    const { groups } = await picker(d, 'scope=everyone&space=personal');
    return groups.flatMap((g) => g.models).find((m) => m.ref.profile === id && m.ref.model === model)?.not;
  };

  // Made, and the owner signs in at the page that the program names.
  const { id } = await open(d, 'claude-plan');
  const [row] = d.rows('SELECT config FROM accounts WHERE id = ?', id);
  const slug = (JSON.parse(String(row?.['config'])) as { provider: { slug: string } }).provider.slug;
  assert.notEqual(slug, 'anthropic', 'the key of the company has that bill');
  const act = (body: Record<string, string>) => d.phone.change('POST', `/models/sign-ins/${id}`, body);
  await act({ act: 'start' });
  await act({ act: 'code', code: GOOD_CODE });
  assert.equal((await at(d, id)).state, 'works');
  const { model } =
    d.host
      .port('modelControl')
      .models(id)
      .find((m) => m.model.includes('haiku')) ?? assert.fail('its smallest model');

  // Without the word on paid extra use it is allowed and answers nothing, and the picker says so.
  const allow = { profile: id, spaces: ['personal'], every: true, trainsNot: true };
  await d.phone.change('POST', '/models/allow', allow);
  await sign(d);
  assert.deepEqual(await not(), {
    ...{ text: 'Needs your word that its paid extra use is off', help: 'allow' },
  });
  await d.phone.change('POST', '/models/allow', { ...allow, noExtraUse: true });
  await sign(d);
  assert.equal(await not(), undefined);

  const choice = fixed({ provider: slug, model, profile: id }, main);
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id: talk, choice });
  assert.equal(await d.ask(talk, 'Hello'), 'succeeded', d.lines.slice(-10).join(''));
  assert.match(last(), /From the plan\./);
  const [who] = d.rows("SELECT answered_by FROM messages WHERE role = 'bot' ORDER BY n DESC LIMIT 1");
  const by = JSON.parse(String(who?.['answered_by'])) as AnsweredBy;
  assert.deepEqual([by.profile, by.model], [id, model], 'the message says who gave it');
  assert.deepEqual(lanes(), ['runtime']);
  assert.equal(existsSync(loginDir(id)), true);

  // A version that is said is that one, and a family alone is the newest of it.
  const beside = await d.thread();
  for (const words of ['Switch to opus 5.5', 'Switch to opus']) await d.ask(beside, words);
  assert.deepEqual(lines(d, beside), [
    'This talk uses claude-opus-5-5 from now on.',
    'This talk uses claude-opus-5-6 from now on.',
  ]);

  // At its limit the next model goes on, in the same message and in the one after it.
  assert.equal(await d.ask(talk, 'And now?'), 'succeeded', d.lines.slice(-10).join(''));
  assert.match(last(), /From the key\./);
  const held = await at(d, id);
  assert.equal(held.state, 'limit');
  assert.equal(typeof held.fullAgainAt, 'number');
  assert.equal((await not())?.until, held.fullAgainAt);

  // Taken away in the middle of an answer, nothing of it is left, and the next model answers that message too.
  d.store.tx((x) => x.prepare('DELETE FROM breakers').run([]));
  const { runId } = await d.phone.send(talk, 'One more');
  await until('the plan is at work', () => transport.sessions.length === 3);
  await d.phone.change('DELETE', `/models/sign-ins/${id}`, {});
  await until('the plan is gone', () => plans(d).length === 0);
  assert.equal(askedOf(join(base, 'login')).at(-1), `auth logout ${id}`);
  assert.equal(existsSync(loginDir(id)), false);
  assert.deepEqual(d.rows('SELECT key FROM meta WHERE instr(key, ?) > 0', id), []);
  assert.deepEqual(d.rows('SELECT provider FROM breakers WHERE instr(provider, ?) > 0', id), []);
  assert.equal(await not(), undefined, 'the picker does not name it any more');
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-10).join(''));
  assert.match(last(), /Again\./);
  assert.equal(await d.ask(talk, 'Still there?'), 'succeeded', d.lines.slice(-10).join(''));
  assert.match(last(), /Still here\./);
  assert.equal(transport.sessions.length, 3, 'the plan was asked three times and never after its end');
});
