import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HelperMethod, HelperParams, JsonObject, OwnerSigned } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Site } from '../../src/browser/sites.ts';
import type { OpenTab } from '../../src/browser/tabs.ts';
import type { FillOrder, Filled, Released } from '../../src/credentials/fill.ts';
import { SignIns } from '../../src/credentials/sign-ins.ts';
import { XinuError } from '../../src/errors.ts';
import type { Helper } from '../../src/helper/client.ts';
import { FakeStage, StageRefusal } from '../support/fake-stage.ts';
import { CARD, DEVICE, codeIs, tempStore } from '../support/temp-store.ts';

const ACCOUNT = 'acc_01JZ0000000000000000000001';
const OTHER = 'dev_01JZ0000000000000000000009';
const PAGE = 'https://shop.example.org/login';
const NAME = 'canary-robin';
const CANARY = 'canary-7312-Quill';

const ok: Filled = {
  result: { ok: true, how: 'owner' },
  flow: [{ path: '/login', fields: ['mail', 'pass'] }],
};
const no = (reason: 'rejected' | 'unconfirmed' | 'denied' | 'expired' | 'host_locked'): Filled => ({
  result: { ok: false, reason },
});

/** The way of a login without a page: what `Fill` would type is taken down by the test. */
function bench(t: TestContext) {
  const s = tempStore(t);
  const { clock, store } = s;
  store.tx((x) => {
    x.prepare(
      `INSERT INTO accounts (id, space, kind, label, origin_url, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'work', 'site', 'Shop', 'https://shop.example.org', 'needs_sign_in', 0, 3, 1, 1, '{}', 1)`,
    ).run([ACCOUNT]);
  });
  const stage = new FakeStage();
  let isLocked = false;
  const helper = {
    call: (m: HelperMethod, p: unknown): Promise<unknown> => {
      const run = (): unknown => {
        if (isLocked && m === 'cred.release_for_fill') throw new XinuError('host_locked', 'locked');
        if (m === 'cred.stage_begin') return stage.begin(p as HelperParams['cred.stage_begin']);
        if (m === 'cred.stage_put') return stage.put(p as HelperParams['cred.stage_put']);
        if (m === 'cred.stage_seal') return stage.seal(p as HelperParams['cred.stage_seal']);
        if (m === 'cred.release_for_fill') return stage.release(p as HelperParams['cred.release_for_fill']);
        if (m === 'cred.stage_drop') return stage.drop(p as HelperParams['cred.stage_drop']);
        return assert.fail(m);
      };
      return Promise.resolve()
        .then(run)
        .catch((e: unknown) => {
          throw e instanceof StageRefusal ? new XinuError(e.code, e.message) : e;
        });
    },
  } as unknown as Pick<Helper, 'call'>;
  const site = { account: ACCOUNT, space: 'work', origin: 'https://shop.example.org' } as unknown as Site;
  const tab = { id: 'lse_1', hold: 'owner_sign_in' } as unknown as OpenTab;
  const typed: Record<string, string>[] = [];
  const bytes: Uint8Array[] = [];
  const x = {
    ...{ clock, store, stage, tab, typed, bytes, gaveUp: 0, audits: [] as JsonObject[] },
    lock: () => (isLocked = true),
    /** What the page makes of the login. */
    page: (): Filled => ok,
    opens: { address: PAGE } as { address: string } | { why: 'unsafe_page' },
  };
  const take = async (release: () => Promise<Released | { refused: string }>): Promise<Filled> => {
    const given = await release();
    if ('refused' in given) return { result: { ok: false, reason: given.refused } } as Filled;
    typed.push(Object.fromEntries(given.fields.map((f) => [f.name, new TextDecoder().decode(f.value)])));
    bytes.push(...given.fields.map((f) => f.value));
    given.wipe();
    return x.page();
  };
  const light = (): void => void (tab.hold = 'owner_sign_in');
  const signIns = new SignIns({
    ...{ clock, log: s.log, store: () => store, helper: () => helper },
    audit: () => ({ append: (_t, e) => void x.audits.push(e.body) }),
    fill: {
      open: () => {
        if ('why' in x.opens) return Promise.resolve(x.opens);
        tab.hold = 'fill';
        return Promise.resolve({
          dark: { back: 'owner_sign_in' as const },
          address: x.opens.address,
          close: light,
        });
      },
      run: async (o: FillOrder) => {
        const done = await take(() => o.release(['username', 'password']));
        if (!('code' in done)) light();
        return done;
      },
    },
    tabOf: (card) => (card === CARD ? tab : null),
    siteOf: () => site,
    lighten: light,
  });
  /** A page that asks for a code, `more` times again. */
  const asksCode = (more = 0): Filled => ({
    result: { ok: false, reason: 'needs_code' },
    code: (release) => {
      x.page = () => (more > 0 ? asksCode(more - 1) : (light(), ok));
      return take(release as never);
    },
    giveUp: () => {
      x.gaveUp += 1;
      light();
      return Promise.resolve();
    },
  });
  const begin = (from: 'sheet' | 'code' = 'sheet', device = DEVICE) =>
    signIns.begin(ACCOUNT, CARD, from, device);
  const enter = async (id: string): Promise<string> => {
    assert.deepEqual(await signIns.put(id, 'username', NAME, DEVICE), {});
    return (await signIns.put(id, 'password', CANARY, DEVICE)).token ?? assert.fail('no token');
  };
  const body = (a: { attempt: string; address: string }, token: string, keep = false) => ({
    ...{
      v: 1 as const,
      kind: 'site_fill' as const,
      expiresAt: clock.now() + 60_000,
      epoch: 1,
      deviceId: DEVICE,
    },
    ...{ nonce: 'n', account: ACCOUNT, address: a.address, attempt: a.attempt, token, keep },
  });
  const signed = (b: ReturnType<typeof body>): OwnerSigned => ({
    ...{ body: canonicalJson(b), keyId: 'k', signature: 's' },
  });
  const fill = (b: ReturnType<typeof body>, device = DEVICE) => signIns.fill(ACCOUNT, b, signed(b), device);
  const config = (): string =>
    String(store.readTx((r) => r.prepare('SELECT config FROM accounts').get())?.['config']);
  return Object.assign(x, { signIns, begin, enter, body, fill, asksCode, config });
}

void test('sheet.stage_first: the tab is dark before the helper takes a stage, and one signature signs in', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  assert.equal(x.tab.hold, 'fill');
  assert.deepEqual([a.address, a.isNew, a.fields], [PAGE, true, ['username', 'password']]);
  const token = await x.enter(a.stageId);
  const done = await x.fill(x.body(a, token, true));
  assert.deepEqual([done.ok, done.kept], [true, false], 'the vault takes none in yet');
  assert.deepEqual(x.typed, [{ username: NAME, password: CANARY }]);
  assert.ok(
    x.bytes.every((b) => b.every((n) => n === 0)),
    'the bytes were overwritten',
  );
  assert.equal(x.stage.stages.size, 0);
  assert.deepEqual(JSON.parse(x.config()), {
    loginUrl: PAGE,
    flow: [{ path: '/login', fields: ['mail', 'pass'] }],
  });
  assert.deepEqual(x.audits, [{ account: ACCOUNT, deviceId: DEVICE, origin: 'https://shop.example.org' }]);
  assert.equal((await x.begin()).isNew, false, 'the page of the last time');
});

void test('stage.wrong_page: a page that is not safe gets no stage, and the owner hears why', async (t) => {
  const x = bench(t);
  x.opens = { why: 'unsafe_page' };
  await assert.rejects(x.begin(), codeIs('conflict'));
  assert.equal(x.stage.stages.size, 0);
  await assert.rejects(x.signIns.begin(ACCOUNT, 'crd_01JZ0000000000000000000009', 'sheet', DEVICE), {
    code: 'conflict',
  });
  x.tab.hold = null;
  x.opens = { address: PAGE };
  await assert.rejects(x.begin(), codeIs('conflict'), 'the owner is not asked to sign in there');
});

void test('stage.fields: only its own fields, from the device that began', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  await assert.rejects(x.signIns.put(a.stageId, 'username', NAME, OTHER), codeIs('not_found'));
  await assert.rejects(x.signIns.put(a.stageId, 'code', '1', DEVICE), codeIs('invalid_argument'));
  await assert.rejects(
    x.signIns.put(a.stageId, 'password', 'é'.repeat(513), DEVICE),
    codeIs('invalid_argument'),
  );
  await assert.rejects(x.signIns.cancel(a.stageId, OTHER), codeIs('not_found'));
  await x.enter(a.stageId);
  await assert.rejects(x.signIns.put(a.stageId, 'password', 'more', DEVICE), codeIs('invalid_argument'));
});

void test('fill.other_signature: a signature for anything else types nothing', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  const token = await x.enter(a.stageId);
  const good = x.body(a, token);
  for (const b of [
    { ...good, address: 'https://shop.example.org/other' },
    { ...good, account: 'acc_01JZ0000000000000000000002' },
    { ...good, token: 'x' },
  ])
    await assert.rejects(x.fill(b), codeIs('approval_mismatch'));
  await assert.rejects(x.fill({ ...good, attempt: 'other' }), codeIs('conflict'));
  await assert.rejects(x.fill(good, OTHER), codeIs('conflict'));
  assert.deepEqual(x.typed, []);
  assert.equal((await x.fill(good)).ok, true);
  await assert.rejects(x.fill(good), codeIs('conflict'));
  assert.equal(x.typed.length, 1);
});

void test('fill.superseded: an account that became another one, or a pause, gets nothing', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  const token = await x.enter(a.stageId);
  x.store.tx((r) => r.prepare('UPDATE accounts SET binding = binding + 1').run([]));
  await assert.rejects(x.fill(x.body(a, token)), codeIs('superseded'));
  x.store.tx((r) =>
    r.prepare("INSERT OR REPLACE INTO meta (key, value, created_at) VALUES ('paused', '1', 0)").run([]),
  );
  await assert.rejects(x.fill(x.body(a, token)), codeIs('paused'));
  await assert.rejects(x.begin(), codeIs('paused'));
  assert.deepEqual(x.typed, []);
});

void test('stage.ends: after two minutes, a cancel, a second one or a stop nothing is left', async (t) => {
  const x = bench(t);
  const over = (): void => {
    assert.equal(x.stage.stages.size, 0);
    assert.equal(x.tab.hold, 'owner_sign_in', 'the page is the owner’s again');
  };
  const late = await x.begin();
  await x.clock.advance(119_999);
  assert.equal(x.stage.stages.size, 1);
  await x.clock.advance(1);
  over();
  await assert.rejects(x.signIns.put(late.stageId, 'username', NAME, DEVICE), codeIs('not_found'));

  await x.signIns.cancel((await x.begin()).stageId, DEVICE);
  over();

  const first = await x.begin();
  const second = await x.begin();
  assert.equal(x.stage.stages.size, 1);
  await assert.rejects(x.signIns.put(first.stageId, 'username', NAME, DEVICE), codeIs('not_found'));
  await x.enter(second.stageId);

  await x.signIns.endAll();
  over();
});

void test('fill.refused_once: every end has its own sentence and leaves no stage', async (t) => {
  const x = bench(t);
  const said = new Set<string>();
  for (const reason of ['rejected', 'unconfirmed'] as const) {
    x.page = () => no(reason);
    const a = await x.begin();
    const done = await x.fill(x.body(a, await x.enter(a.stageId)));
    assert.deepEqual([done.ok, done.why], [false, reason]);
    said.add(done.words);
    assert.equal(x.stage.stages.size, 0);
  }
  const a = await x.begin();
  const token = await x.enter(a.stageId);
  x.lock();
  const done = await x.fill(x.body(a, token));
  assert.equal(done.why, 'host_locked');
  said.add(done.words);
  assert.equal(said.size, 3);
  assert.equal(x.config(), '{}', 'only a sign-in that worked is remembered');
});

void test('fill.code_typed: a code goes with the first signature, and may be mistyped', async (t) => {
  const x = bench(t);
  await assert.rejects(x.begin('code'), codeIs('conflict'));
  x.page = () => x.asksCode(1);
  const a = await x.begin();
  const first = await x.fill(x.body(a, await x.enter(a.stageId)));
  assert.equal(first.why, 'needs_code');
  assert.equal(x.tab.hold, 'fill', 'it stays dark');
  await assert.rejects(x.begin(), codeIs('conflict'));
  await assert.rejects(x.begin('code', OTHER), codeIs('conflict'));

  const wrong = await x.begin('code');
  assert.equal((await x.signIns.put(wrong.stageId, 'code', '000000', DEVICE)).result?.why, 'needs_code');
  const right = await x.begin('code');
  assert.equal((await x.signIns.put(right.stageId, 'code', '481516', DEVICE)).result?.ok, true);
  assert.deepEqual(x.typed.slice(1), [{ code: '000000' }, { code: '481516' }]);
  assert.equal(x.tab.hold, 'owner_sign_in');
});

void test('fill.code_late: a page waits five minutes for its code', async (t) => {
  const x = bench(t);
  x.page = () => x.asksCode();
  const a = await x.begin();
  await x.fill(x.body(a, await x.enter(a.stageId)));
  await x.clock.advance(300_000);
  assert.equal(x.gaveUp, 1);
  await assert.rejects(x.begin('code'), codeIs('conflict'));
  assert.equal((await x.begin()).isNew, true, 'and the owner can begin again');
});
