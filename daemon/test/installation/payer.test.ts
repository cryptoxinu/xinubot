import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ModelDoor, ModelSignIn } from '@xinu/proto';
import { NOT_HERE, forgetSignIn, isPaidFor, noteSignIn } from '../../src/installation/payer.ts';
import { signedInAs } from '../../src/runtime/claude-plan/door.ts';
import { PlanLeaves } from '../../src/runtime/plan-leaves.ts';
import { accountId } from '../support/sign-in.ts';
import { sign } from '../support/two-models.ts';
import { KEY, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const HOST = 'Robin';
const ACCOUNT = accountId('');
const hosted = (t: TestContext): Promise<WholeDaemon> =>
  wholeDaemon(t, [], { hosted: { operatorName: HOST } });
const doors = async (d: WholeDaemon) =>
  (await d.phone.call('GET', '/models/doors')) as unknown as { signIns: ModelSignIn[]; doors: ModelDoor[] };
const mine = async (d: WholeDaemon): Promise<ModelSignIn> =>
  (await doors(d)).signIns.find((s) => s.id === ACCOUNT) ?? assert.fail('the sign-in is gone');
/** Whether anything of the person may go there now. */
const mayAnswer = (d: WholeDaemon): boolean =>
  d.host.port('allowedChain')([{ provider: 'fake', model: 'main', profile: ACCOUNT }], {
    ...{ spaces: ['personal'], dataClass: 'personal', private: false, health: false },
  }).length === 1;
const allow = (d: WholeDaemon, more: Record<string, string> = {}) =>
  d.phone.change('POST', '/models/allow', { profile: ACCOUNT, spaces: ['personal'], ...more });

test('payer.recorded, account.confirmed: a new key is used only after the person said whose it is and who pays', async (t) => {
  const d = await hosted(t);
  assert.deepEqual([(await mine(d)).payer, mayAnswer(d)], ['self', true]);

  await d.phone.change('POST', `/secrets/${KEY}`, { value: 'a-key-of-somebody' });
  const asks = await mine(d);
  assert.deepEqual([asks.payer, asks.payerAsk, mayAnswer(d)], [undefined, true, false]);
  await assert.rejects(allow(d), { code: 'invalid_argument', message: /"field":"payer"/ });

  await allow(d, { payer: 'operator' });
  assert.equal(mayAnswer(d), false, 'it counts once it is signed');
  const { pending } = (await d.phone.call('GET', '/policy')) as unknown as { pending: { diff: string }[] };
  assert.match(
    pending[0]?.diff ?? '',
    /does not say whose account this is.*\n?.*Whoever runs this computer pays/s,
  );
  await sign(d);
  assert.deepEqual([(await mine(d)).payer, mayAnswer(d)], ['operator', true]);
});

test('payer.recorded: on a computer of the own nobody is asked, and nobody else can pay', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.phone.change('POST', `/secrets/${KEY}`, { value: 'another-key' });
  const seen = await mine(d);
  assert.deepEqual([seen.payer, seen.payerAsk, mayAnswer(d)], [undefined, undefined, true]);
  await assert.rejects(allow(d, { payer: 'operator' }), { code: 'invalid_argument' });
});

test('runtime.own_signin: whoever signs in at a plan is asked anew, and one who was there all the time is not', async (t) => {
  const d = await hosted(t);
  const { clock } = d.host;
  const heard: (number | undefined)[] = [];
  const holds: Parameters<typeof signedInAs>[0]['holds'] = {
    heardSignIn: () => 3,
    signInOk: (_, generation) => {
      heard.push(generation);
      return true;
    },
  };
  const parts = { store: () => d.store, provider: () => 'fake', holds, clock };
  const entry = { paidBy: { [ACCOUNT]: { by: 'self', account: null, at: clock.now() + 1 } } };
  const counts = (): boolean => d.store.readTx((r) => isPaidFor(r, entry, ACCOUNT));
  signedInAs(parts, ACCOUNT, { email: 'kim@example.com', wasThere: true });
  assert.equal(counts(), true);
  d.later(10);
  signedInAs(parts, ACCOUNT, { email: 'kim@example.com', wasThere: false });
  assert.equal(counts(), false);
  // Another account can also come in at the program itself, without a sign-in here.
  const later = { paidBy: { [ACCOUNT]: { by: 'self', account: null, at: clock.now() + 1 } } };
  const stillCounts = (): boolean => d.store.readTx((r) => isPaidFor(r, later, ACCOUNT));
  assert.equal(stillCounts(), true);
  d.later(10);
  signedInAs(parts, ACCOUNT, { email: 'sam@example.com', wasThere: true });
  assert.equal(stillCounts(), false);
  assert.deepEqual(heard, [3, undefined, 3]);
});

test('ST-177: the plan of a company whose terms bar it is not offered, and no word of the person opens it', async (t) => {
  const own = await wholeDaemon(t, []);
  const isCodex = (x: ModelDoor): boolean => x.id === 'codex-plan';
  assert.ok((await doors(own)).doors.some(isCodex), 'at a computer of the own it is there');
  const d = await hosted(t);
  const there = (await doors(d)).doors;
  assert.ok(!there.some(isCodex) && there.some((x) => x.id === 'claude-plan'));
  await assert.rejects(d.phone.change('POST', '/models/doors/codex-plan', {}), { code: 'not_found' });

  // One that came along with a copy from a computer of the own.
  d.store.tx((x) => {
    const provider = { slug: 'fake', kind: 'plan_login', runtime: 'codex' };
    x.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([JSON.stringify({ provider }), ACCOUNT]);
    noteSignIn(x, 'something else', 0);
  });
  await assert.rejects(d.phone.change('POST', `/models/sign-ins/${ACCOUNT}`, { act: 'start' }), {
    ...{ code: 'unsupported', message: new RegExp(NOT_HERE) },
  });
  assert.equal(mayAnswer(d), false);
});

test('ST-177: no leave for unattended work counts here, also one that came along with a copy', async (t) => {
  const d = await hosted(t);
  const deps = { store: () => d.store, clock: d.host.clock };
  new PlanLeaves(deps).grant({ account: ACCOUNT, work: 'all', turnsPerDay: 5 });
  const here = new PlanLeaves({ ...deps, isHosted: () => true });
  const work = { bot: 'primary', automation: null, mandate: null };
  const covers = (leaves: PlanLeaves): boolean => d.store.readTx((r) => leaves.coversWork(r, work, ACCOUNT));
  assert.deepEqual([covers(new PlanLeaves(deps)), covers(here)], [true, false]);
  assert.throws(() => here.grant({ account: ACCOUNT, work: 'all', turnsPerDay: 5 }), { code: 'unsupported' });
});

test('payer.recorded: of a sign-in that is gone nothing says any more when it was made', async (t) => {
  const d = await wholeDaemon(t, []);
  const gone = accountId('G');
  const names = [gone, `provider.fake.${gone}`, ACCOUNT, `provider.fake.${ACCOUNT}`];
  d.store.tx((x) => names.forEach((name) => noteSignIn(x, name, 5)));
  d.store.tx((x) => forgetSignIn(x, gone));
  const left = d.rows("SELECT key FROM meta WHERE key GLOB 'signed_in_at:*' ORDER BY key");
  assert.deepEqual(
    left.map((r) => r['key']),
    [`signed_in_at:${ACCOUNT}`, `signed_in_at:provider.fake.${ACCOUNT}`],
  );
});
