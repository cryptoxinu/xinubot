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
import { forgetRefusals, isRefusedInPlan, refuseInPlan } from '../../src/models/plan-refusals.ts';
import { PLAN_RUNTIMES } from '../../src/models/types.ts';
import { SHIPPED } from '../../src/models/vendor-list.ts';
import { itemsInForce } from '../../src/policy/signed-items.ts';
import { claudePlanModule } from '../../src/runtime/claude-plan/module.ts';
import { contextPolicy } from '../../src/runtime/provider-check.ts';
import type { AnsweredBy } from '../../src/store/messages.ts';
import { NONE } from '../../src/tools/labels.ts';
import { GOOD_CODE, askedOf, claudeProgram } from '../support/claude-program.ts';
import { until } from '../support/engine-start.ts';
import { PlanProbe, type Step, answers, resultOk } from '../support/plan-daemon.ts';
import { accountId } from '../support/sign-in.ts';
import { letIn, notMe, pairAtHost, told } from '../support/strangers.ts';
import {
  ITS_ID,
  THREE,
  doors,
  leftToAutomatic,
  picker,
  price,
  threeModels,
} from '../support/three-models.ts';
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
    said.map((b) => [b['added'], b['act'], b['removed']]),
    [
      [true, undefined, undefined],
      [undefined, 'take_away', undefined],
      [undefined, undefined, true],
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
    ['failed', `${GATEWAY.label} does not answer`],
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

test('doors.new_key: with a new key its own list counts at once, and nothing that was said of the one before', async (t) => {
  const refuses = { expect: { provider: 'other' }, events: [{ error: { code: 'provider_auth' } }] } as const;
  const d = await wholeDaemon(t, [{ ...refuses, events: [...refuses.events] }], { signIns: [SECOND] });
  await d.host.need('bots');
  const made = await open(d, 'address', { ...GATEWAY, address: d.server.baseUrl('openai_compatible') });
  const hand = (name: string, value: string) => d.phone.change('POST', `/secrets/${name}`, { value });
  await hand(made.keyName ?? '', 'a-good-key-of-the-test');
  const { models = 0 } = await at(d, made.id);
  const all = d.script.script.models;
  const one = all.find((m) => m.provider === 'other') ?? assert.fail();
  all.push({ ...one, model: 'opened-by-the-second-key' });
  await hand(made.keyName ?? '', 'another-good-key-of-the-test');
  assert.deepEqual([(await at(d, made.id)).state, (await at(d, made.id)).models], ['works', models + 1]);

  // Refused in an answer, and then a good one is handed over.
  const its = accountId('B');
  const id = await d.thread();
  const choice = fixed({ provider: 'other', model: 'second', profile: its });
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  await d.ask(id, 'Hello');
  const { state, keyName = '' } = await at(d, its);
  assert.equal(state, 'lost');
  await hand(keyName, 'the-key-after-it');
  assert.equal((await at(d, its)).state, 'works');
});

test("doors.stranger: what a device that was never the owner's did to the sign-ins is on the card, and Automatic is as before", async (t) => {
  const program = new Program();
  const d = await wholeDaemon(t, [], { ...program.with, signIns: [SECOND] });
  await d.thread();
  const { id } = await open(d, 'claude-plan');
  program.signIns.set(id, { step: 'signed_in' });
  const bounds = () => d.rows('SELECT ask_first, careful_from_micro FROM model_bounds')[0];
  const automatic = (by: typeof d.phone, body: Record<string, string | number | null>) =>
    by.change('POST', '/models/automatic', body);
  await automatic(d.phone, { askFirst: 'other', carefulFromMicro: 5_000_000 });
  const before = bounds();

  const other = await pairAtHost(d);
  for (const act of ['sign_out', 'start']) await other.change('POST', `/models/sign-ins/${id}`, { act });
  await other.change('DELETE', `/models/sign-ins/${accountId('B')}`, {});
  await other.change('POST', '/models/doors/openai-key', {});
  const { signIn } = await other.change('POST', '/models/doors/google-key', {});
  await other.change('DELETE', `/models/sign-ins/${(signIn as { id: string }).id}`, {});
  program.isInstalled = false;
  await other.call('POST', '/runtime/install/claude');
  await automatic(other, { carefulFromMicro: null });
  await automatic(other, { askFirst: null });
  assert.notDeepEqual(bounds(), before);
  await notMe(d, other);
  assert.deepEqual(bounds(), before);
  const { host } = new URL(d.server.baseUrl('openai_compatible'));
  assert.deepEqual(told(d).slice(1), [
    'What Automatic may take is again as you had it.',
    'It added a sign-in at OpenAI. Remove it if you do not want it.',
    `It took a sign-in at ${host} away. Sign in there again.`,
    'It signed in at Claude again. Sign out there and in again.',
    'It had the program of a plan put in place. It is the one that you would have got too.',
  ]);

  // What the owner has said since stays, and a sign-out that could not be finished took the sign-in away.
  const next = await pairAtHost(d);
  await automatic(next, { carefulFromMicro: null });
  await automatic(d.phone, { carefulFromMicro: 7_000_000 });
  program.signIns.set(id, { step: 'signed_in' });
  program.isStuck = true;
  await assert.rejects(next.change('POST', `/models/sign-ins/${id}`, { act: 'sign_out' }), {
    code: 'provider_error',
  });
  await notMe(d, next);
  assert.equal(bounds()?.['careful_from_micro'], 7_000_000);
  for (const line of [
    'It changed what Automatic may take, and that was changed again since. Look at it under your models.',
    'It took a sign-in at Claude away. Sign in there again.',
  ])
    assert.ok(told(d).includes(line), told(d).join('\n'));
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
      ['claude-proxy', 'Claude proxy', ['address', 'name', 'key']],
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
    ['claude-proxy', { ...GATEWAY, address: 'http://127.0.0.1:8080/v1' }],
    ['claude-proxy', { ...GATEWAY, address: 'https://localhost/v1', withoutKey: true }],
    ['claude-proxy', { ...GATEWAY, address: '/private/../proxy.sock' }],
    ['claude-proxy', { ...GATEWAY, address: 'https://localhost/v1?key=bad' }],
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
    ...{ stop: () => Promise.resolve(), forget: () => Promise.resolve(), removeBy: '' },
    signOut: act('sign_out', { step: 'signed_out' }),
    models: () => [{ id: 'big', efforts: ['low', 'high'], takesImages: true }],
    room: () => room,
    training: { ask: 'Is training off in Claude?', where: 'Settings, then Privacy' },
    unasked: '',
  };
  const d = await wholeDaemon(t, [], { without: ['claude-plan'], rules: () => registerPlanDoor(door) });
  const made = await open(d, 'claude-plan');
  assert.deepEqual(
    [made.state, made.paid, made.vendorName, made.keyName],
    ['signed_out', 'plan', 'Claude', undefined],
  );
  assert.equal(made.trainingAsk, 'Is training off in Claude?');
  assert.match(made.extraUseAsk ?? '', /^Paid extra use is off/);
  const does = async (what: 'start' | 'cancel' | 'sign_out'): Promise<ModelSignIn> =>
    (await d.phone.change('POST', `/models/sign-ins/${made.id}`, { act: what }))[
      'signIn'
    ] as unknown as ModelSignIn;
  const begun = await does('start');
  assert.deepEqual(
    [begun.state, begun.verificationUrl, begun.userCode],
    ['waiting', waiting.verificationUrl, waiting.userCode],
  );
  // One that is not known to be the owner's may begin no sign-in, and so it sees nothing with which one is ended.
  const stranger = await letIn(d, d.phone);
  const { signIns } = await stranger.call('GET', '/models/doors');
  const seen = (signIns as unknown as ModelSignIn[]).find((s) => s.id === made.id) ?? assert.fail();
  assert.deepEqual([seen.state, seen.verificationUrl, seen.userCode], ['waiting', undefined, undefined]);
  assert.equal((await at(d, made.id)).userCode, waiting.userCode, 'the phone of the owner');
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
  assert.deepEqual(await text(), ['works', 'Signed in. 62% left']);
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
  isInstalled = true;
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
      runtime: 'claude',
      program: () => ({ step: this.isInstalled ? 'ready' : 'not_installed' }),
      install: () => {
        this.isInstalled = true;
      },
      signIn: (id) => this.signIns.get(id) ?? { step: 'signed_out' },
      start: (id) => act('start', id, { step: 'waiting', verificationUrl: 'https://vendor.example/device' }),
      cancel: (id) => act('cancel', id, { step: 'signed_out' }),
      stop: () => Promise.resolve(),
      signOut: (id) => act('sign_out', id, { step: 'signed_out' }),
      forget: (id) => {
        this.signIns.delete(id);
        return Promise.resolve();
      },
      removeBy: 'open the page of the vendor.',
      ...{ models: () => this.models, room: () => null, training: { ask: '', where: '' }, unasked: '' },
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
  await d.thread();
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
  assert.equal(program.done.at(-1), `sign_out ${id}`);
  assert.deepEqual(lines(d, '%'), [], 'the vendor knows, so there is nothing for the owner to do');

  // Signed out by hand, and the company cannot be told: nothing uses it any more, and it is tried for a day.
  const other = await open(d, 'claude-plan');
  program.signIns.set(other.id, { step: 'signed_in' });
  program.isStuck = true;
  await assert.rejects(d.phone.change('POST', `/models/sign-ins/${other.id}`, { act: 'sign_out' }), {
    code: 'provider_error',
  });
  assert.deepEqual([(await doors(d)).signIns.some((x) => x.id === other.id), plans(d)], [false, [other.id]]);
  await d.stop();
  d = await wholeDaemon(t, [], { ...program.with, root: d.root, clockOff: 25 * 60 * 60_000 });
  await d.host.need('connections');
  await until('nobody tries any more', () => plans(d).length === 0);
  assert.equal(program.signIns.has(other.id), false, 'nothing is left of it here');
  assert.deepEqual(lines(d, '%'), [
    'Xinu Bot has forgotten Claude plan. To end it at Claude plan too: open the page of the vendor.',
  ]);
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

test('doors.newer_top: a later version of the dearest class is off until it is signed itself, and the signed one stays', async (t) => {
  const program = new Program();
  const model = { efforts: [], takesImages: false, contextTokens: 200_000, maxOutputTokens: 16_000 };
  program.models = ['some-fable-5', 'some-opus-5'].map((id) => ({ ...model, id }));
  const d = await wholeDaemon(t, [], program.with);
  await d.host.need('bots');
  const { id } = await open(d, 'claude-plan');
  program.signIns.set(id, { step: 'signed_in' });
  const allow = async (more: Record<string, unknown>): Promise<void> => {
    await d.phone.change('POST', '/models/allow', {
      profile: id,
      spaces: ['personal'],
      ...more,
    });
    await sign(d);
  };
  await allow({ every: true, trainsNot: true, noExtraUse: true });
  const FAMILY = 'claude/fable';
  const rows = async () => {
    const { automatic } = await picker(d, 'scope=everyone&space=personal');
    return automatic.families
      .filter((f) => f.id.startsWith(FAMILY))
      .map((f) => [f.id, f.ref?.model, f.isOn, f.needsSignature]);
  };
  assert.deepEqual(await rows(), [[FAMILY, 'some-fable-5', false, true]]);
  await allow({ models: ['some-fable-5'], automatic: true });
  assert.deepEqual(await rows(), [[FAMILY, 'some-fable-5', true, false]]);

  program.models = [...program.models, { ...model, id: 'some-fable-5-1' }];
  const newer = `${FAMILY}/some-fable-5-1`;
  assert.deepEqual(await rows(), [
    [FAMILY, 'some-fable-5', true, false],
    [newer, 'some-fable-5-1', false, true],
  ]);
  // The switch of the family is for the signed one, and with it off nothing more is asked for.
  await d.phone.change('POST', '/models/automatic', { off: [FAMILY] });
  assert.deepEqual(await rows(), [[FAMILY, 'some-fable-5', false, false]]);
  await d.phone.change('POST', '/models/automatic', { on: [FAMILY] });

  await allow({ models: ['some-fable-5-1'], automatic: true });
  assert.deepEqual(await rows(), [[FAMILY, 'some-fable-5-1', true, false]]);
});

test('doors.refused: a model that the vendor refuses to a plan is passed over for a day, or until somebody signs in anew', async (t) => {
  const program = new Program();
  const model = { efforts: [], takesImages: false, contextTokens: 200_000, maxOutputTokens: 16_000 };
  program.models = ['big', 'other'].map((id) => ({ ...model, id }));
  const d = await wholeDaemon(t, [], program.with);
  await d.host.need('bots');
  const { id } = await open(d, 'claude-plan');
  program.signIns.set(id, { step: 'signed_in' });
  const yes = { profile: id, spaces: ['personal'], every: true, trainsNot: true, noExtraUse: true };
  await d.phone.change('POST', '/models/allow', yes);
  await sign(d);
  const nots = async () => {
    const { groups } = await picker(d, 'scope=everyone&space=personal');
    return groups
      .flatMap((g) => g.models)
      .filter((m) => m.ref.profile === id)
      .map((m) => [m.ref.model, m.not?.text]);
  };
  const open_ = [
    ['big', undefined],
    ['other', undefined],
  ];
  assert.deepEqual((await nots()).toSorted(), open_);
  const refuse = (): void =>
    d.store.tx((x) => refuseInPlan(x, { profile: id, model: 'big', now: d.host.clock.now() }));
  refuse();
  assert.deepEqual((await nots()).toSorted(), [
    ['big', 'Not in your plan'],
    ['other', undefined],
  ]);
  const DAY = 24 * 60 * 60_000;
  const isRefused = (after: number): boolean =>
    d.store.readTx((r) => isRefusedInPlan(r, { profile: id, model: 'big', now: d.host.clock.now() + after }));
  assert.deepEqual([isRefused(DAY - 60_000), isRefused(DAY)], [true, false], 'a plan can grow');
  d.store.tx((x) => forgetRefusals(x, id));
  assert.deepEqual((await nots()).toSorted(), open_);
});

test('doors.only_public: a key confirmed for one space alone names the other one, and that is what the policy does', async (t) => {
  const d = await threeModels(t, []);
  const allow = async (body: Record<string, string[] | boolean>): Promise<void> => {
    await d.phone.change('POST', '/models/allow', { profile: ITS_ID, ...body });
    await sign(d);
  };
  const goes = (space: string, isPublic: boolean): boolean => {
    const ref = { provider: 'other', profile: ITS_ID, model: 'swift-1' };
    const own = contextPolicy(NONE, space);
    const context = isPublic ? { ...own, dataClass: 'public' as const, private: false } : own;
    return d.host.port('allowedChain')([ref], context).length === 1;
  };
  /** What the app says of each space, against what the policy lets go there. */
  const held = async (spaces: string[], onlyPublic: string[] | undefined): Promise<void> => {
    const now = await at(d, ITS_ID);
    assert.deepEqual([now.spaces?.toSorted(), now.onlyPublic?.toSorted()], [spaces, onlyPublic]);
    for (const space of spaces)
      assert.deepEqual(
        [goes(space, false), goes(space, true)],
        [onlyPublic?.includes(space) !== true, true],
        space,
      );
  };
  await allow({ spaces: [], without: ['personal'] });
  await allow({ spaces: ['work'], every: true });
  await held(['work'], ['work']);
  await allow({ spaces: ['personal'], every: true, trainsNot: true });
  await held(['personal', 'work'], ['work']);
  assert.equal((await at(d, ITS_ID)).trainsNot, undefined, 'it is not said for each of them');
  await allow({ spaces: ['work'], every: true, trainsNot: true });
  await held(['personal', 'work'], undefined);
  // One signature that says it of one space and takes it back in the other.
  await allow({ spaces: ['personal', 'work'], every: true, trainsNotIn: ['work'] });
  await held(['personal', 'work'], ['personal']);
  for (const wrong of [
    { spaces: ['personal'], trainsNotIn: ['work'] },
    { spaces: ['personal'], trainsNotIn: ['personal'], trainsNot: true },
  ])
    await assert.rejects(allow(wrong), /what is said of training/);
  await held(['personal', 'work'], ['personal']);
});

test('doors.without: a space that is turned off may not use the sign-in any more, once that is signed', async (t) => {
  const d = await threeModels(t, []);
  const allow = (body: Record<string, string[] | boolean>) =>
    d.phone.change('POST', '/models/allow', { profile: ITS_ID, ...body });
  const shown = async () => {
    const { spaces = [], trainsNot } = await at(d, ITS_ID);
    return [spaces.toSorted(), trainsNot];
  };
  const answers = (): boolean[] =>
    ['personal', 'work'].map((space) => {
      const ref = { provider: 'other', profile: ITS_ID, model: 'swift-1' };
      return d.host.port('allowedChain')([ref], contextPolicy(NONE, space)).length === 1;
    });
  await allow({ spaces: ['personal', 'work'], every: true, trainsNot: true });
  await sign(d);
  assert.deepEqual(
    [await shown(), answers()],
    [
      [['personal', 'work'], true],
      [true, true],
    ],
  );

  const off = { spaces: ['personal'], without: ['work'], every: true };
  assert.ok((await allow(off))['pendingId']);
  const { pending } = (await d.phone.call('GET', '/policy')) as unknown as { pending: { diff: string }[] };
  assert.match(
    pending[0]?.diff ?? '',
    /Work may not use this sign-in at 127\.0\.0\.1:\d+ \(you call it Other\)\./,
  );
  assert.deepEqual(answers(), [true, true], 'nothing changes before the signature');
  await sign(d);
  assert.deepEqual(
    [await shown(), answers()],
    [
      [['personal'], true],
      [true, false],
    ],
  );
  assert.deepEqual(await allow(off), {}, 'nothing is left to sign');

  // Personal may use what nobody has said anything of, so it has to be said there.
  await allow({ spaces: [], without: ['personal'] });
  await sign(d);
  assert.deepEqual(
    [await shown(), answers()],
    [
      [[], undefined],
      [false, false],
    ],
  );
  for (const bad of [{ spaces: [] }, { spaces: ['work'], without: ['work'], every: true }])
    await assert.rejects(allow(bad), { code: 'invalid_argument' });

  await allow({ spaces: ['work'], every: true });
  await sign(d);
  assert.deepEqual(
    [await shown(), answers()],
    [
      [['work'], true],
      [false, true],
    ],
  );
  await allow({ spaces: ['work'], every: true, trainsNot: false });
  await sign(d);
  assert.deepEqual(
    [await shown(), answers()],
    [
      [['work'], undefined],
      [false, false],
    ],
    'the word is taken back',
  );
});

test('doors.account: the word on what is paid is of the account, so it is new in every space, and that on training too', async (t) => {
  const program = new Program();
  const d = await wholeDaemon(t, [], program.with);
  const { id } = await open(d, 'claude-plan');
  program.signIns.set(id, { step: 'signed_in' });
  const said = (): unknown[] =>
    d.store.readTx((r) =>
      itemsInForce(r, 'provider_entry').flatMap(({ key, value }) => {
        const { billing, trains } = value as { billing?: { at: number }; trains?: string };
        return billing === undefined ? [] : [[key.split('/')[0], trains, billing.at]];
      }),
    );
  const allow = async (body: Record<string, string[] | boolean>): Promise<number> => {
    await d.phone.change('POST', '/models/allow', { profile: id, ...body });
    const now = d.host.clock.now();
    await sign(d);
    return now;
  };
  await allow({ spaces: ['personal', 'work'], every: true, trainsNot: true, noExtraUse: true });
  assert.deepEqual(
    said().map((x) => (x as string[])[1]),
    ['no', 'no'],
  );
  await allow({ spaces: ['personal'], noExtraUse: true });
  const after = said() as [string, string, number][];
  assert.deepEqual(
    new Set(after.map(([space, trains]) => `${space} ${trains}`)),
    new Set(['personal unknown', 'work unknown']),
  );
  assert.equal(new Set(after.map((x) => x[2])).size, 1, 'one word for both');
});

test('doors.signed: each kind of yes stands in the text that is signed, and an address is never called a company', async (t) => {
  const program = new Program();
  const d = await wholeDaemon(t, [], { ...program.with, signIns: [SECOND] });
  await d.host.need('bots');
  type Shown = { diff: string; words: string[] };
  const shown = async (profile: string, body: Record<string, boolean | string[]>): Promise<Shown> => {
    await d.phone.change('POST', '/models/allow', { profile, spaces: ['personal'], ...body });
    const { pending } = (await d.phone.call('GET', '/policy')) as unknown as { pending: Shown[] };
    await sign(d);
    return pending[0] ?? assert.fail('nothing waits');
  };
  // At this address is no company that is known here, whatever somebody calls it.
  const address = d.server.baseUrl('openai_compatible');
  const its = await open(d, 'address', { label: 'Anthropic', address });
  await d.phone.change('POST', `/secrets/${its.keyName ?? ''}`, { value: 'a-key-of-the-test' });
  const { host } = new URL(address);
  assert.equal((await at(d, its.id)).address, host);
  const every = await shown(its.id, { every: true, trainsNot: true });
  const named = await shown(its.id, { every: false, models: ['second'], automatic: true });
  for (const { diff, words } of [every, named]) {
    const said = [...words, ...diff.split('\n').slice(1)].join('\n');
    assert.ok(words.every((w) => w.startsWith(`${host} (you call it Anthropic) may answer in Personal`)));
    assert.doesNotMatch(said.replaceAll(`${host} (you call it Anthropic)`, ''), /anthropic/i);
  }
  for (const line of [
    /Personal may use every model of .+ through this sign-in, also those that come later, up to 30 dollars for a million tokens, within your limit of 100 dollars a day\./,
    /You confirm that .+ does not learn from what it gets\./,
  ])
    assert.match(every.diff, line);
  assert.match(named.diff, /Its models: "second"\./);
  assert.match(named.diff, /Automatic may take Second by itself, for the hardest work\./);

  const plan = await open(d, 'claude-plan');
  program.signIns.set(plan.id, { step: 'signed_in' });
  const ofPlan = await shown(plan.id, { every: true, trainsNot: true, noExtraUse: true });
  assert.match(
    ofPlan.diff,
    /every model of Claude through this sign-in, also those that come later, on your plan\./,
  );
  assert.match(ofPlan.diff, /You have seen that paid extra use is switched off in that plan\./);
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

test('doors.extra_use: what costs more than a plan is asked in the words of its own company', async (t) => {
  const d = await threeModels(t, []);
  // A plan that comes later brings its sentence too, or its page could never be finished.
  const own = new Map(SHIPPED.vendors.flatMap((v) => (v.plans ?? []).map((p) => [p, v.extraUseAsk ?? ''])));
  assert.match(own.get('claude') ?? '', /^Paid extra use is off/);
  // The owner ticks it, and a tick beside a question says neither yes nor no.
  for (const [plan, words] of own) assert.doesNotMatch(words, /\?/, plan);
  const credits = own.get('codex') ?? '';
  for (const word of [/automatic reload of credits/, /Settings, then Usage/, /balance of bought credits/])
    assert.match(credits, word);
  assert.doesNotMatch(credits, /paid extra use/i);
  for (const runtime of PLAN_RUNTIMES) {
    const provider = { slug: 'other', kind: 'plan_login', runtime };
    d.store.tx((x) =>
      x.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([JSON.stringify({ provider }), ITS_ID]),
    );
    assert.equal((await at(d, ITS_ID)).extraUseAsk, own.get(runtime), runtime);
  }
});

test('automatic.plans: a plan is for what the owner writes, and not for what a timer or another run began', async (t) => {
  const program = new Program();
  const limits = { contextTokens: 200_000, maxOutputTokens: 16_000 };
  program.models = [{ ...limits, id: 'claude-sonnet-5-6', efforts: [], takesImages: false }];
  const d = await wholeDaemon(t, [says('other', 'Here.')], { ...program.with, signIns: [THREE] });
  await d.host.need('bots');
  price(d, 'swift-1', 1, 5);
  price(d, 'plain-1', 3, 15);
  price(d, 'grand-1', 5, 25);
  await d.phone.change('POST', '/models/allow', { profile: ITS_ID, spaces: ['personal'], every: true });
  await sign(d);
  const threadId = await leftToAutomatic(d);
  assert.equal(await d.ask(threadId, 'Compare these two offers for me.'), 'succeeded');
  const { id } = await open(d, 'claude-plan');
  program.signIns.set(id, { step: 'signed_in' });
  const yes = { profile: id, spaces: ['personal'], every: true, trainsNot: true, noExtraUse: true };
  await d.phone.change('POST', '/models/allow', yes);
  await sign(d);

  const runId = String(d.rows('SELECT id FROM runs')[0]?.['id']);
  const own = { source: 'owner', attended: 1, automation: null, parent_id: null, link: null };
  const chosen = (as: Partial<Record<keyof typeof own, string | number>>) => {
    const { source, attended, automation, parent_id, link } = { ...own, ...as };
    d.store.tx((x) =>
      x
        .prepare(
          'UPDATE runs SET source = ?, attended = ?, automation = ?, parent_id = ?, link = ? WHERE id = ?',
        )
        .run([source, attended, automation, parent_id, link, runId]),
    );
    const found = d.host.port('modelChoice').resolve('talk', { space: 'personal', threadId, runId });
    return [found.mode, found.chain.some((r) => r.profile === id), found.automatic?.work];
  };
  assert.deepEqual(chosen({}), ['automatic', true, 'strong']);
  // Even a plan that may answer this owner turn cannot give a second opinion.
  const where = { space: 'personal', threadId, runId };
  const beside = d.store.readTx((r) =>
    d.host.port('modelChoice').otherMaker(r, where, { first: main, wanted: 500_000 }),
  );
  assert.ok(beside.ok);
  assert.ok(beside.chain.every((ref) => ref.provider === 'other' && ref.profile !== id));
  // The owner may be watching all of these, and the words of the talk are not what they were begun with.
  for (const as of [
    { automation: 'morning' },
    { source: 'automation' },
    { source: 'bot', link: 'result' },
    { parent_id: runId },
    { attended: 0 },
  ])
    assert.deepEqual(chosen(as).slice(0, 2), ['automatic', false], JSON.stringify(as));
  for (const as of [{ parent_id: runId }, { attended: 0 }])
    assert.notEqual(chosen(as)[2], 'strong', JSON.stringify(as));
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
  const shown = async (profile: string) => {
    const { groups } = await picker(d, 'scope=everyone&space=personal');
    return groups.flatMap((g) => g.models).filter((m) => m.ref.profile === profile);
  };
  /** Why its row says that it does not answer now. The row itself has to be there. */
  const not = async () => {
    const row = (await shown(id)).find((m) => m.ref.model === model);
    return (row ?? assert.fail('the picker does not name it')).not;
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
  const unsaid = await at(d, id);
  assert.deepEqual([unsaid.noExtraUse, unsaid.trainsNot], [undefined, undefined]);
  await d.phone.change('POST', '/models/allow', { ...allow, noExtraUse: true });
  await sign(d);
  assert.equal(await not(), undefined);
  const { noExtraUse, trainsNot, address } = await at(d, id);
  assert.deepEqual(
    [noExtraUse, trainsNot, address],
    [true, true, undefined],
    'the page opens as it was signed',
  );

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
  assert.deepEqual(await shown(id), [], 'the picker does not name it any more');
  assert.ok((await shown(accountId('B'))).length > 0, 'and still names the key beside it');
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-10).join(''));
  assert.match(last(), /Again\./);
  assert.equal(await d.ask(talk, 'Still there?'), 'succeeded', d.lines.slice(-10).join(''));
  assert.match(last(), /Still here\./);
  assert.equal(transport.sessions.length, 3, 'the plan was asked three times and never after its end');
});
