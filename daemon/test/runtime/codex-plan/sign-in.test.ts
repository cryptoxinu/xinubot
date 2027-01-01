import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import assert from 'node:assert/strict';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { Breakers } from '../../../src/models/breakers.ts';
import { isRefusedInPlan } from '../../../src/models/plan-refusals.ts';
import { Profiles, planSignInOf } from '../../../src/models/profiles.ts';
import { lastAccount, rememberAccount, signedBilling } from '../../../src/runtime/claude-plan/billing.ts';
import { planHolds } from '../../../src/runtime/claude-plan/holds.ts';
import { SignIns } from '../../../src/runtime/codex-plan/sign-in.ts';
import { PlanLogins } from '../../../src/runtime/plan-logins.ts';
import { signed } from '../../support/engine-start.ts';
import { FakeCodex, type FakeCodexOptions, VERSION, limitsAt } from '../../support/fake-codex.ts';
import { onEnd } from '../../support/on-end.ts';
import { type TempStore, tempStore } from '../../support/temp-store.ts';

const ACCOUNT = 'acc_00000000000000000000000001';
const HOUR = 60 * 60_000;

interface Lab extends TempStore {
  codex: FakeCodex;
  signs: SignIns;
  plans: PlanLogins;
  holds: ReturnType<typeof planHolds>;
  /** The folder with the folders of the sign-ins. */
  logins: string;
  remove(): void;
  /** As Connections marks a row before it takes it away. */
  leaving(): void;
}
function lab(
  t: TestContext,
  o: FakeCodexOptions = {},
  installed = () => Promise.resolve(),
  afterEnd?: () => void,
): Lab {
  const s = tempStore(t);
  const { clock, log } = s;
  const store = () => s.store;
  const logins = join(s.dir.root, 'runtimes', 'logins', 'codex');
  const codex = new FakeCodex({ logins, ...o });
  const holds = planHolds({ breakers: new Breakers(store, clock), store, clock, runtime: 'codex' });
  s.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'provider', 'ChatGPT', 'ok', 0, 1, 1, 1, ?, 0)`,
      )
      .run([
        ACCOUNT,
        JSON.stringify({ provider: { slug: 'chatgpt', kind: 'plan_login', runtime: 'codex' } }),
      ]),
  );
  const plans: PlanLogins = new PlanLogins({
    runtime: 'codex',
    ...{ root: logins, store, clock, log: () => log },
    letGo: (account) => holds.forget(account),
    giveUp: (account) => signs.cancel(account),
    tell: (account) => signs.tell(account),
    drop: (tx, account) => signs.drop(tx, account),
    known: () => signs.known(),
  });
  const signs: SignIns = new SignIns({
    ...{ store, clock, log: () => log, holds, logins: plans, installed },
    program: {
      clock,
      log,
      version: VERSION,
      start: async (options) => {
        const started = await codex.start(options);
        return {
          ...started,
          end: async () => {
            await started.end();
            afterEnd?.();
          },
        };
      },
    },
    providerOf: (id) => planSignInOf(s.store, id)?.provider ?? null,
  });
  onEnd(t, () => signs.stop());
  return {
    ...s,
    ...{ codex, signs, plans, holds, logins },
    leaving: () =>
      s.store.tx((tx) => tx.prepare("UPDATE accounts SET state = 'removing' WHERE id = ?").run([ACCOUNT])),
    remove: () => s.store.tx((tx) => tx.prepare('DELETE FROM accounts WHERE id = ?').run([ACCOUNT])),
  };
}
const start = () => ({ account: ACCOUNT, check: null, signal: new AbortController().signal });
/** Until its state is another than `waiting`. */
async function decided(x: Lab): Promise<void> {
  for (let n = 0; n < 500 && x.signs.state(ACCOUNT).step === 'waiting'; n++)
    await new Promise((r) => setTimeout(r, 5));
}

test('codex.sign_in: a page and a code, then the plan with its models as the program names them', async (t) => {
  const x = lab(t, {
    account: null,
    models: [
      { id: 'gpt-large', efforts: ['low', 'high', 'ultra'], window: 500_000 },
      { id: 'gpt-small', images: false, asEntry: true, window: 272_000 },
      { id: 'gpt-untold' },
      { id: 'gpt-hidden', hidden: true },
      { id: '../odd' },
    ],
  });
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'signed_out' });
  assert.deepEqual(x.signs.models(ACCOUNT), []);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'signed_in', plan: 'plus', email: 'o…@example.test' });
  const about = { description: 'A model.', takesImages: true };
  assert.deepEqual(x.signs.models(ACCOUNT), [
    { ...about, id: 'gpt-large', name: 'GPT-LARGE', efforts: ['low', 'high'], contextTokens: 500_000 },
    {
      ...{ ...about, takesImages: false },
      ...{ id: 'gpt-small', name: 'GPT-SMALL', efforts: ['low', 'medium'], contextTokens: 272_000 },
    },
    { ...about, id: 'gpt-untold', name: 'GPT-UNTOLD', efforts: ['low', 'medium'] },
  ]);
  assert.equal(x.signs.room(ACCOUNT)?.usedPct, 10);
  assert.ok(
    x.codex.starts.every((s) => s.isOver),
    'nothing goes on running',
  );
  const note = x.store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key LIKE 'codex_plan:%'").get());
  assert.match(String(note?.['value']), /o…@example\.test/, 'the address is kept masked for the page');
});

test('codex.sign_in: while it waits the page and the code are shown, and a second begin changes nothing', async (t) => {
  const x = lab(t, { login: 'never' });
  await x.signs.begin(ACCOUNT);
  const waiting = {
    ...{ step: 'waiting', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-12345' },
  };
  assert.deepEqual(x.signs.state(ACCOUNT), waiting);
  await x.signs.begin(ACCOUNT);
  assert.equal(x.codex.starts.length, 1);
  await x.signs.cancel(ACCOUNT);
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'signed_out' });
  assert.ok(x.codex.starts.every((s) => s.isOver));
});

test('codex.sign_in: a code that nobody types runs out', async (t) => {
  const x = lab(t, { login: 'never' });
  await x.signs.begin(ACCOUNT);
  await x.clock.advance(15 * 60_000);
  await decided(x);
  const s = x.signs.state(ACCOUNT);
  assert.ok(s.step === 'failed' && /ran out/.test(s.reason));
});

/** A step that a test lets go on when it wants to. */
function held(): { until: Promise<void>; go: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { until: promise, go: resolve };
}
async function asked(x: Lab, method: string): Promise<void> {
  for (let n = 0; n < 500 && !x.codex.told.some((c) => c.method === method); n++)
    await new Promise((r) => setTimeout(r, 5));
}

test('codex.sign_in: typed in the last second it is done, however long the list of the models takes', async (t) => {
  const [typed, listed] = [held(), held()];
  const x = lab(t, {
    before: (m) =>
      m === 'account/login/completed' ? typed.until : m === 'model/list' ? listed.until : undefined,
  });
  await x.signs.begin(ACCOUNT);
  await x.clock.advance(15 * 60_000 - 1_000);
  typed.go();
  await asked(x, 'model/list');
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'waiting' }, 'the code is used, so it is shown no more');
  await x.clock.advance(20_000);
  listed.go();
  await decided(x);
  assert.equal(x.signs.state(ACCOUNT).step, 'signed_in', JSON.stringify(x.signs.state(ACCOUNT)));
  assert.equal(x.signs.models(ACCOUNT).length, 1);
});

test('codex.sign_in: it stands without the list, which is asked for again by whoever looks', async (t) => {
  const x = lab(t, { before: (m) => (m === 'model/list' ? Promise.reject(new Error()) : undefined) });
  await x.signs.begin(ACCOUNT);
  await decided(x);
  assert.equal(x.signs.state(ACCOUNT).step, 'signed_in', JSON.stringify(x.signs.state(ACCOUNT)));
  delete x.codex.o.before;
  assert.deepEqual(x.signs.models(ACCOUNT), []);
  for (let n = 0; n < 500 && x.signs.models(ACCOUNT).length === 0; n++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(x.signs.models(ACCOUNT)[0]?.id, 'gpt-test');
});

const FAILS: [string, FakeCodexOptions, RegExp][] = [
  ['refused on the page', { login: 'refused' }, /not finished/],
  ['no code for this account', { login: 'no_code' }, /security settings of ChatGPT/],
  ['a vendor out of reach', { login: 'unreachable' }, /could not be reached/],
  ['a page of somebody else', { loginPage: 'https://auth.openai.com.example.test/x' }, /no address/],
  ['a page without a lock', { loginPage: 'http://auth.openai.com/x' }, /no address/],
  ['a key in the place of a plan', { account: { type: 'apiKey' } }, /no ChatGPT plan/],
];
for (const [what, o, why] of FAILS)
  test(`codex.sign_in_fails: ${what}`, async (t) => {
    const x = lab(t, o);
    await x.signs.begin(ACCOUNT);
    await decided(x);
    const s = x.signs.state(ACCOUNT);
    assert.ok(s.step === 'failed', JSON.stringify(s));
    assert.match(s.reason, why);
    assert.deepEqual(x.signs.models(ACCOUNT), []);
  });

test('codex.sign_in: a model with which the program would offer more than our tools is not listed', async (t) => {
  const x = lab(t, {
    models: [{ id: 'gpt-good' }, { id: 'gpt-bad' }],
    aside: (tell, threadId) => {
      if (threadId === 'thread-3')
        tell('item/started', { threadId, item: { type: 'webSearch', id: 'w', query: '' } });
    },
  });
  await x.signs.begin(ACCOUNT);
  await decided(x);
  assert.deepEqual(
    x.signs.models(ACCOUNT).map((m) => m.id),
    ['gpt-good'],
  );
});

test('codex.sign_in: giving up does not wait for an installation', async (t) => {
  const x = lab(t, {}, () => new Promise(() => undefined));
  const begun = x.signs.begin(ACCOUNT);
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'waiting' });
  await x.signs.cancel(ACCOUNT);
  await begun;
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'signed_out' });
  assert.equal(x.codex.starts.length, 0);
});

test('codex.sign_out: it ends what works with the sign-in, and nothing of it stays', async (t) => {
  const x = lab(t);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  x.store.tx((tx) => rememberAccount(tx, ACCOUNT, { email: 'owner@example.test' }, 1));
  const signal = new AbortController().signal;
  await x.signs.start({ account: ACCOUNT, check: null, signal });
  await x.plans.signOut(ACCOUNT);
  assert.ok(
    x.codex.told.some((c) => c.method === 'account/logout'),
    'the vendor hears of it',
  );
  assert.ok(x.codex.starts.every((s) => s.isOver));
  assert.deepEqual(readdirSync(x.logins), []);
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'signed_out' });
  assert.equal(
    x.store.readTx((r) => lastAccount(r, ACCOUNT)),
    null,
  );
});

test('codex.sign_out: a sign-in that is being taken away leaves nothing, however often it is asked', async (t) => {
  const x = lab(t);
  x.holds.modelRefused(ACCOUNT, 'main');
  await x.signs.begin(ACCOUNT);
  await decided(x);
  assert.equal(
    x.store.readTx((r) => isRefusedInPlan(r, { profile: ACCOUNT, model: 'main', now: x.clock.now() })),
    false,
    'whoever signs in can have another plan',
  );
  const key = { provider: 'chatgpt', profile: ACCOUNT };
  x.holds.limit(key, x.clock.now() + HOUR);
  x.holds.signInLost(key, 'it was refused');
  x.holds.billingLapsed(key);
  x.holds.modelRefused(ACCOUNT, 'main');
  x.store.tx((tx) => rememberAccount(tx, ACCOUNT, { email: 'owner@example.test' }, 1));
  x.leaving();
  assert.equal(x.signs.state(ACCOUNT).step, 'signed_out');
  // The page asks, and the sweep that follows the change of the row comes at the same moment.
  await Promise.all([x.plans.signOut(ACCOUNT), x.signs.sweep()]);
  await x.plans.signOut(ACCOUNT);
  assert.equal(x.codex.told.filter((c) => c.method === 'account/logout').length, 1);
  assert.deepEqual(readdirSync(x.logins), []);
  const left = (table: string, column: string): number =>
    x.store.readTx(
      (r) => r.prepare(`SELECT 1 FROM ${table} WHERE instr(${column}, ?) > 0`).all([ACCOUNT]).length,
    );
  assert.deepEqual([left('breakers', 'provider'), left('meta', 'key')], [0, 0]);
});

/** The owner's word that the sign-in bills its plan alone, and whether it holds. */
function theBill(x: Lab): { sign: (version: number) => void; isSafe: () => boolean } {
  const value = (at: number): JsonObject => ({
    ...{ slug: 'chatgpt', kind: 'model', dataClasses: ['public'], trains: 'unknown' },
    billing: { plan: true, overage: false, account: ACCOUNT, at },
  });
  return {
    sign: (version) =>
      x.store.tx((tx) =>
        signed(tx, {
          ...{ kind: 'provider_entry', key: 'personal/chatgpt', value: value(x.clock.now()) },
          ...{ at: x.clock.now(), version },
        }),
      ),
    isSafe: () => signedBilling(() => x.store)(ACCOUNT).planOnly,
  };
}
const ANOTHER = { type: 'chatgpt', email: 'another@example.test', planType: 'pro' };

test('codex.sign_in: over one that works, that one is signed out first, and its bill does not hold', async (t) => {
  const x = lab(t);
  const { sign, isSafe } = theBill(x);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  sign(1);
  const working = await x.signs.start(start());
  await x.clock.advance(1_000);
  assert.equal(isSafe(), true);
  x.codex.o.account = ANOTHER;
  // Two devices ask at the same moment.
  await Promise.all([x.signs.begin(ACCOUNT), x.signs.begin(ACCOUNT)]);
  await decided(x);
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'signed_in', plan: 'pro', email: 'a…@example.test' });
  assert.equal(isSafe(), false, 'it was said of somebody else');
  const count = (method: string): number => x.codex.told.filter((c) => c.method === method).length;
  assert.deepEqual([count('account/logout'), count('account/login/start')], [1, 2]);
  assert.ok(
    x.codex.starts.every((s) => s.isOver),
    'and what worked with it has ended',
  );
  await working.end();
});

test('codex.sign_in: without the old file whoever comes in is compared with the one before', async (t) => {
  for (const [who, holds] of [
    [undefined, true],
    [ANOTHER, false],
    [{ type: 'chatgpt', planType: 'plus' }, false],
  ] as const) {
    const x = lab(t);
    const { sign, isSafe } = theBill(x);
    await x.signs.begin(ACCOUNT);
    await decided(x);
    sign(1);
    rmSync(join(x.logins, ACCOUNT, 'auth.json'));
    await x.clock.advance(1_000);
    if (who !== undefined) x.codex.o.account = who;
    await x.signs.begin(ACCOUNT);
    await decided(x);
    assert.deepEqual([x.signs.state(ACCOUNT).step, isSafe()], ['signed_in', holds], JSON.stringify(who));
  }
});

test('codex.sign_out: what was signed of the bill does not hold for whoever signs in next', async (t) => {
  const x = lab(t);
  const { sign, isSafe } = theBill(x);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  sign(1);
  assert.equal(isSafe(), true);
  await x.clock.advance(1_000);
  await x.plans.signOut(ACCOUNT);
  await x.plans.signOut(ACCOUNT);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  assert.equal(x.signs.state(ACCOUNT).step, 'signed_in');
  assert.equal(isSafe(), false);
  await x.clock.advance(1_000);
  sign(2);
  assert.equal(isSafe(), true);
});

test('codex.sweep: what belongs to an account that is gone is erased, and the rest stays', async (t) => {
  const x = lab(t);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  mkdirSync(join(x.logins, 'acc_gone'));
  writeFileSync(join(x.logins, 'acc_gone', 'auth.json'), '{}');
  await x.signs.sweep();
  assert.deepEqual(readdirSync(x.logins), [ACCOUNT]);
  assert.equal(x.signs.state(ACCOUNT).step, 'signed_in');
  x.remove();
  await x.signs.sweep();
  assert.deepEqual(readdirSync(x.logins), []);
  assert.equal(
    x.store.readTx((r) => r.prepare("SELECT 1 AS n FROM meta WHERE key LIKE 'codex_plan:%'").all()).length,
    0,
  );
});

test('codex.restore: the note without the sign-in of this Mac counts as signed out', async (t) => {
  const x = lab(t);
  delete x.codex.o.logins;
  await x.signs.begin(ACCOUNT);
  await decided(x);
  assert.ok(!existsSync(join(x.logins, ACCOUNT, 'auth.json')));
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'signed_out' });
});

test('codex.restore: what a restore has signed out is chosen again after a new sign-in, and not before', async (t) => {
  const x = lab(t);
  const isLost = (): boolean | undefined =>
    new Profiles(() => x.store, []).read().profiles.find((p) => p.profile === ACCOUNT)?.signInLost;
  await x.signs.begin(ACCOUNT);
  await decided(x);
  const models = [{ id: 'gpt-large', contextTokens: 500_000, maxOutputTokens: 16_000, capabilities: [] }];
  x.store.tx((tx) =>
    tx
      .prepare(
        "UPDATE accounts SET state = 'needs_sign_in', config = json_set(config, '$.provider.models', json(?)) WHERE id = ?",
      )
      .run([JSON.stringify(models), ACCOUNT]),
  );
  assert.deepEqual([x.signs.state(ACCOUNT), isLost()], [{ step: 'signed_out' }, true]);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  assert.deepEqual([x.signs.state(ACCOUNT).step, isLost()], ['signed_in', false]);
});

test('codex.lost: a lost sign-in is shown with its time until the next good one', async (t) => {
  const x = lab(t);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  x.holds.signInLost({ provider: 'chatgpt', profile: ACCOUNT }, 'it was refused');
  assert.deepEqual(x.signs.state(ACCOUNT), { step: 'lost', since: x.clock.now() });
  await x.signs.begin(ACCOUNT);
  await decided(x);
  assert.equal(x.signs.state(ACCOUNT).step, 'signed_in');
});

test('codex.models: an old list is asked for again when somebody looks at it, and only then', async (t) => {
  const x = lab(t);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  const before = x.codex.starts.length;
  x.codex.o.models = [{ id: 'gpt-later' }];
  x.codex.o.limits = limitsAt(70);
  await x.clock.advance(7 * HOUR);
  assert.equal(x.codex.starts.length, before, 'nothing asks by itself');
  assert.deepEqual(
    x.signs.models(ACCOUNT).map((m) => m.id),
    ['gpt-test'],
  );
  for (let n = 0; n < 500 && x.signs.models(ACCOUNT)[0]?.id !== 'gpt-later'; n++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(x.signs.models(ACCOUNT)[0]?.id, 'gpt-later');
  assert.equal(x.signs.room(ACCOUNT)?.usedPct, 70);
  assert.equal(x.codex.starts.length, before + 1);
});

test('codex.stop: it waits for what is under way, and nothing starts after it', async (t) => {
  const x = lab(t);
  let isSwept = false;
  const sweep = x.signs.sweep().then(() => (isSwept = true));
  const late = assert.rejects(x.signs.start(start()), /is stopping/);
  await x.signs.stop();
  assert.equal(isSwept, true, 'else it would make the folder of a daemon again that has stopped');
  await Promise.all([sweep, late]);
  assert.equal(x.codex.starts.length, 1);
  assert.ok(x.codex.starts.every((s) => s.isOver));
  await assert.rejects(x.signs.start(start()), /is stopping/);
  assert.equal(x.codex.starts.length, 1);
});

const count = (x: Lab, method: string): number => x.codex.told.filter((c) => c.method === method).length;
/** What is kept of the sign-in, besides its row. */
const keptOf = (x: Lab): string[] =>
  x.store.readTx((r) =>
    r
      .prepare('SELECT key FROM meta WHERE instr(key, ?) > 0 ORDER BY key')
      .all([ACCOUNT])
      .map((m) => String(m['key']).split(':')[0] ?? ''),
  );

test('codex.sign_out: a start that is under way ends too, once, and makes no folder behind it', async (t) => {
  const x = lab(t);
  await x.signs.begin(ACCOUNT);
  await decided(x);
  const slow = held();
  x.codex.o.before = (m) => (m === 'start' ? slow.until : undefined);
  const late = x.codex.starts.length;
  const talk = assert.rejects(x.signs.start(start()), { code: 'provider_auth' });
  const out = x.plans.signOut(ACCOUNT);
  delete x.codex.o.before;
  slow.go();
  await Promise.all([talk, out]);
  assert.deepEqual([x.codex.starts[late]?.isOver, x.codex.starts[late]?.ends], [true, 1]);
  assert.equal(count(x, 'account/logout'), 1);
  assert.deepEqual(readdirSync(x.logins), []);
  // And nothing begins with it while it is on its way out.
  const stuck = held();
  await x.signs.begin(ACCOUNT);
  await decided(x);
  x.codex.o.before = (m) => (m === 'account/logout' ? stuck.until : undefined);
  const again = x.plans.signOut(ACCOUNT);
  await assert.rejects(x.signs.start(start()), { code: 'provider_auth' });
  stuck.go();
  await again;
});

test('codex.sign_out: child exit alone cannot release a writer whose shutdown failed', async (t) => {
  let confirmed = false;
  const x = lab(t, {}, undefined, () => {
    if (!confirmed) throw new Error('shutdown unconfirmed');
  });
  const up = await x.signs.start(start());
  await assert.rejects(up.end(), /shutdown unconfirmed/);
  await up.child.exited;
  await assert.rejects(x.plans.signOut(ACCOUNT), /shutdown unconfirmed/);
  assert.equal(x.plans.isLeaving(ACCOUNT), true);
  assert.equal(existsSync(join(x.logins, ACCOUNT)), true);
  confirmed = true;
  await x.plans.signOut(ACCOUNT);
  assert.equal(x.plans.isLeaving(ACCOUNT), false);
  assert.deepEqual(readdirSync(x.logins), []);
});

test('codex.sign_out: only plain files in the account folder enter the transition', async (t) => {
  for (const name of ['auth.json', 'auth.leaving', 'folder']) {
    const x = lab(t);
    const folder = join(x.logins, ACCOUNT);
    const other = join(x.dir.root, 'other');
    mkdirSync(other);
    writeFileSync(join(other, 'auth.json'), '{}');
    mkdirSync(x.logins, { recursive: true });
    if (name === 'folder') symlinkSync(other, folder);
    else {
      mkdirSync(folder);
      symlinkSync(join(other, 'auth.json'), join(folder, name));
    }
    await assert.rejects(x.plans.signOut(ACCOUNT), { code: 'provider_error' });
    assert.equal(x.codex.starts.length, 0);
    assert.deepEqual(readdirSync(other), ['auth.json']);
    assert.ok(lstatSync(name === 'folder' ? folder : join(folder, name)).isSymbolicLink());
  }
});

test('codex.sign_out: only the two names of an interrupted logout may share a file', async (t) => {
  const x = lab(t);
  const folder = join(x.logins, ACCOUNT);
  mkdirSync(folder, { recursive: true });
  const login = join(folder, 'auth.json');
  const other = join(x.dir.root, 'extra');
  writeFileSync(login, '{}');
  linkSync(login, other);
  await assert.rejects(x.plans.signOut(ACCOUNT), { code: 'provider_error' });
  assert.equal(x.codex.starts.length, 0);
  rmSync(other);
  linkSync(login, join(folder, 'auth.leaving'));
  await x.plans.signOut(ACCOUNT);
  assert.equal(count(x, 'account/logout'), 1);
  assert.ok(!existsSync(folder));
});

test('codex.sign_out: the retry file is in place before the program starts', async (t) => {
  const x = lab(t);
  const folder = join(x.logins, ACCOUNT);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'auth.json'), '{}');
  let ready = false;
  x.codex.o.before = (method) => {
    if (method === 'start') ready = existsSync(join(folder, 'auth.leaving'));
    return undefined;
  };
  await x.plans.signOut(ACCOUNT);
  assert.ok(ready);
  assert.equal(count(x, 'account/logout'), 1);
});

test('codex.sign_out: when OpenAI did not hear of it nothing uses the login, and it is told again until it has', async (t) => {
  const x = lab(t, { notTold: 'error sending request' });
  await x.signs.begin(ACCOUNT);
  await decided(x);
  for (let n = 1; n < 3; n++) {
    await assert.rejects(x.plans.signOut(ACCOUNT), { code: 'provider_error' });
    assert.equal(count(x, 'account/logout'), n);
    assert.deepEqual(x.signs.state(ACCOUNT), { step: 'signed_out', isLeaving: true });
    await assert.rejects(x.signs.start(start()), { code: 'provider_auth' });
    // The login is what it takes to end the login, and the program had taken its own away.
    assert.deepEqual(readdirSync(join(x.logins, ACCOUNT)), ['auth.leaving']);
  }
  // Nobody signs in over it, or the first login would be good for ever.
  await assert.rejects(x.signs.begin(ACCOUNT), /could not be signed out at OpenAI yet/);
  assert.equal(count(x, 'account/login/start'), 1);
  // The other plan sweeps the same store first at startup.
  const other = new PlanLogins({
    runtime: 'claude',
    root: join(x.dir.root, 'claude', 'logins'),
    store: () => x.store,
    clock: x.clock,
    log: () => x.log,
    letGo: () => undefined,
  });
  await other.sweep();
  assert.equal(x.plans.isLeaving(ACCOUNT), true);
  // A daemon that starts anew goes on with it.
  delete x.codex.o.notTold;
  await x.signs.sweep();
  assert.deepEqual([x.signs.state(ACCOUNT), readdirSync(x.logins)], [{ step: 'signed_out' }, []]);
  assert.deepEqual(keptOf(x), ['plan_billing_lapse'], 'its bill has to be signed for anew');
  await x.signs.begin(ACCOUNT);
  await decided(x);
  assert.equal(x.signs.state(ACCOUNT).step, 'signed_in');
});

test('codex.sign_out: a login that OpenAI does not know any more has ended, and one that it could not look at has not', async (t) => {
  for (const [answer, isOver] of [
    ['400 Bad Request: {"error":"invalid_token"}', true],
    ['401 Unauthorized: ', true],
    ['408 Request Timeout: ', false],
    ['429 Too Many Requests: ', false],
    ['503 Service Unavailable: ', false],
  ] as const) {
    const x = lab(t, { notTold: `failed to revoke refresh_token: ${answer}` });
    await x.signs.begin(ACCOUNT);
    await decided(x);
    const out = x.plans.signOut(ACCOUNT);
    if (isOver) await out;
    else await assert.rejects(out, { code: 'provider_error' });
    assert.equal(x.plans.isLeaving(ACCOUNT), !isOver, answer);
  }
});

test('codex.restore: a login that lies there still after a restore is ended at a start, for the page says that nobody is signed in', async (t) => {
  const x = lab(t, { notTold: 'error sending request' });
  await x.signs.begin(ACCOUNT);
  await decided(x);
  x.store.tx((tx) => tx.prepare("UPDATE accounts SET state = 'needs_sign_in' WHERE id = ?").run([ACCOUNT]));
  await x.signs.sweep();
  assert.equal(count(x, 'account/logout'), 1);
  assert.deepEqual(readdirSync(x.logins), [], 'whatever OpenAI has heard, as nobody waits for it');
  await x.signs.sweep();
  assert.equal(count(x, 'account/logout'), 1);
});

test('codex.restore_grant: with no login files only the same owner keeps the grant', async (t) => {
  for (const email of ['other@example.test', 'owner@example.test']) {
    const x = lab(t, { account: null });
    x.store.tx((t) => rememberAccount(t, ACCOUNT, { email, organization: 'Personal' }, 0));
    const leaves = new PlanLeaves({ store: () => x.store, clock: x.clock, isHosted: () => false });
    leaves.grant({ account: ACCOUNT, work: 'all', turnsPerDay: 20 });
    x.store.tx((tx) => tx.prepare("UPDATE accounts SET state='needs_sign_in'").run([]));
    await x.signs.begin(ACCOUNT);
    await decided(x);
    const live = x.store.readTx((r) => r.prepare('SELECT id FROM plan_leaves WHERE ended_at IS NULL').all());
    assert.equal(live.length, email === 'owner@example.test' ? 1 : 0, email);
  }
});
