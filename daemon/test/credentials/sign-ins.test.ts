import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { FillAnswer, HelperMethod, HelperParams, JsonObject, OwnerSigned } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { CardEnd } from '../../src/browser/challenges.ts';
import type { Claimed, Site } from '../../src/browser/sites.ts';
import type { OpenTab } from '../../src/browser/tabs.ts';
import type { SignInFailure } from '../../src/browser/types.ts';
import { type FillOrder, type Filled, type Released, stepOf } from '../../src/credentials/fill.ts';
import { changeAttempt, endLeft, insertAttempt, outcomeFor } from '../../src/credentials/rows.ts';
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
const FLOW = [stepOf('/login', ['mail', 'pass'])];

/** The `binding` of the account at the beginning. A site without a name raises it by one. */
const AS: Claimed = { from: 3, to: 3 };
const ok: Filled = { result: { ok: true, how: 'owner' }, flow: FLOW, claimed: AS };
const toConfirm: Filled = { result: { ok: false, reason: 'to_confirm' }, flow: FLOW };
const no = (reason: Exclude<SignInFailure, 'needs_code' | 'to_confirm'>): Filled => ({
  result: { ok: false, reason },
});
/**
 * Where the sign-in waits for something: the page is looked at before a stage and once more, the helper is asked for the
 * stage and for the login, the login is there, it was sent.
 */
type At = 'open' | 'stage' | 'looked' | 'release' | 'given' | 'sent';
/** What the others may do goes through a microtask or two. */
const settled = (): Promise<void> => new Promise((r) => setImmediate(r));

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
  const order: string[] = [];
  const at: Partial<Record<At, () => unknown>> = {};
  let isLocked = false;
  const helper = {
    call: async (m: HelperMethod, p: unknown): Promise<unknown> => {
      order.push(m);
      if (m === 'cred.stage_begin') await at.stage?.();
      if (m === 'cred.release_for_fill') await at.release?.();
      if (isLocked && m === 'cred.release_for_fill') throw new XinuError('host_locked', 'locked');
      try {
        if (m === 'cred.stage_begin') return stage.begin(p as HelperParams['cred.stage_begin']);
        if (m === 'cred.stage_put') return stage.put(p as HelperParams['cred.stage_put']);
        if (m === 'cred.stage_seal') return stage.seal(p as HelperParams['cred.stage_seal']);
        if (m === 'cred.release_for_fill') return stage.release(p as HelperParams['cred.release_for_fill']);
        if (m === 'cred.stage_drop') return stage.drop(p as HelperParams['cred.stage_drop']);
      } catch (e) {
        throw e instanceof StageRefusal ? new XinuError(e.code, e.message) : e;
      }
      return assert.fail(m);
    },
  } as unknown as Pick<Helper, 'call'>;
  const site = { account: ACCOUNT, space: 'work', origin: 'https://shop.example.org' } as unknown as Site;
  const tab = { id: 'lse_1', runId: null, hold: 'owner_sign_in' } as unknown as OpenTab;
  const typed: Record<string, string>[] = [];
  const bytes: Uint8Array[] = [];
  const x = {
    ...{ clock, store, stage, tab, typed, bytes, order, at, gaveUp: 0, answered: 0, refused: 0 },
    audits: [] as JsonObject[],
    lock: () => (isLocked = true),
    /** What the page makes of the login. */
    page: (): Filled => ok,
    opens: { address: PAGE } as { address: string } | { why: 'unsafe_page' },
  };
  const light = (): void => void (tab.hold = 'owner_sign_in');
  const over = (o: FillOrder, done: Filled): Filled => {
    o.over?.(done);
    light();
    return done;
  };
  /** As `Fill` goes about it: it asks after each wait, and tells before it types. */
  const take = async (
    o: FillOrder,
    release: () => Promise<Released | { refused: SignInFailure }>,
  ): Promise<Filled> => {
    const refused = (why: SignInFailure): Filled => over(o, no(why as 'denied'));
    await at.looked?.();
    const given = await release();
    if ('refused' in given) return refused(given.refused);
    bytes.push(...given.fields.map((f) => f.value));
    await at.given?.();
    const why = o.halted?.() ?? null;
    if (why !== null) {
      given.wipe();
      return refused(why);
    }
    o.sending?.();
    typed.push(Object.fromEntries(given.fields.map((f) => [f.name, new TextDecoder().decode(f.value)])));
    given.wipe();
    await at.sent?.();
    const done = x.page();
    return 'code' in done ? done : over(o, done);
  };
  let last: FillOrder | null = null;
  const signIns = new SignIns({
    ...{ clock, log: s.log, store: () => store, helper: () => helper },
    audit: () => ({ append: (_t, e) => void x.audits.push(e.body) }),
    fill: {
      open: async () => {
        if ('why' in x.opens) return x.opens;
        order.push('dark');
        tab.hold = 'fill';
        await at.open?.();
        return {
          ...{ dark: { back: 'owner_sign_in' as const }, address: x.opens.address, document: 'doc-1' },
          ...{ fields: ['username' as const, 'password' as const], close: light },
        };
      },
      again: async () => {
        await at.open?.();
        if ('why' in x.opens) return x.opens;
        return { address: x.opens.address, document: 'doc-1', fields: ['username', 'password'] };
      },
      run: (o: FillOrder) => {
        last = o;
        return take(o, () => o.release(['username', 'password']));
      },
    },
    tabOf: (card) => (card === CARD ? tab : null),
    siteOf: () => site,
    lighten: light,
    signedIn: () => (x.answered += 1),
    refused: () => (x.refused += 1),
  });
  /** A page that asks for a code, `more` times again. */
  const asksCode = (more = 0): Filled => ({
    result: { ok: false, reason: 'needs_code' },
    code: (release) => {
      x.page = () => (more > 0 ? asksCode(more - 1) : ok);
      return take(last ?? assert.fail('no order'), release);
    },
    giveUp: () => {
      x.gaveUp += 1;
      light();
      return Promise.resolve();
    },
  });
  const begin = (from: 'sheet' | 'code' = 'sheet', device = DEVICE) =>
    signIns.begin(ACCOUNT, CARD, from, device);
  const enter = async (id: string, device = DEVICE): Promise<string> => {
    assert.deepEqual(await signIns.put(id, 'username', NAME, device), {});
    return (await signIns.put(id, 'password', CANARY, device)).token ?? assert.fail('no token');
  };
  const body = (a: { attempt: string; address: string }, token: string, keep = false, device = DEVICE) => ({
    ...{ v: 1 as const, kind: 'site_fill' as const, expiresAt: clock.now() + 60_000, epoch: 1 },
    ...{ deviceId: device, nonce: 'n', account: ACCOUNT, address: a.address, attempt: a.attempt },
    ...{ token, keep },
  });
  const signed = (b: ReturnType<typeof body>): OwnerSigned => ({
    ...{ body: canonicalJson(b), keyId: 'k', signature: 's' },
  });
  /** The two halves of the route: the transaction of the signature, and what comes after its commit. */
  const accept = (b: ReturnType<typeof body>, device = DEVICE): string =>
    store.tx((tx) => signIns.accept(tx, ACCOUNT, b, signed(b), device));
  const fill = async (b: ReturnType<typeof body>, device = DEVICE): Promise<FillAnswer> => {
    const id = accept(b, device);
    await signIns.run(id);
    return signIns.answer(id);
  };
  /** From the tap to the answer. */
  const whole = async (keep = false): Promise<FillAnswer> => {
    const a = await begin();
    return fill(body(a, await enter(a.stageId), keep));
  };
  const config = (): string =>
    String(store.readTx((r) => r.prepare('SELECT config FROM accounts').get())?.['config']);
  const rows = (): string[] =>
    store
      .readTx((r) => r.prepare('SELECT phase, outcome FROM sign_ins ORDER BY rowid').all())
      .map((r) => `${String(r['phase'])} ${String(r['outcome'])}`);
  const change = (sql: string): void => void store.tx((r) => r.prepare(sql).run([]));
  /** Its card has an end, in the transaction of that card. */
  const card = (end: CardEnd['end'], by: CardEnd['by'], claimed: Claimed | null = null): void => {
    store.tx((r) => {
      signIns.cardEnded(r, { tab: tab.id, end, by, claimed });
    });
  };
  const more = { signIns, card, begin, enter, body, accept, fill, whole, asksCode, config, rows, change };
  return Object.assign(x, more);
}
type Bench = ReturnType<typeof bench>;
/** Nothing is left of a sign-in: no stage, no dark, no open row. */
function isOver(x: Bench): void {
  assert.equal(x.stage.stages.size, 0);
  assert.equal(x.tab.hold, 'owner_sign_in', 'the page is the owner’s again');
  assert.ok(
    x.rows().every((r) => r.startsWith('over ')),
    x.rows().join(),
  );
  assert.ok(
    x.bytes.every((b) => b.every((n) => n === 0)),
    'the bytes were overwritten',
  );
}

void test('sheet.stage_first: the tab is dark before the helper takes a stage, and one signature signs in', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  assert.deepEqual(x.order, ['dark', 'cred.stage_begin']);
  assert.equal(x.tab.hold, 'fill');
  assert.deepEqual([a.address, a.isNew, a.fields], [PAGE, true, ['username', 'password']]);
  const token = await x.enter(a.stageId);
  const done = await x.fill(x.body(a, token, true));
  assert.deepEqual([done.ok, done.kept], [true, false], 'the vault takes none in yet');
  assert.deepEqual(x.typed, [{ username: NAME, password: CANARY }]);
  assert.equal(x.answered, 1, 'the card is answered');
  isOver(x);
  assert.deepEqual(JSON.parse(x.config()), { loginUrl: PAGE, flow: FLOW });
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
  assert.deepEqual(x.rows(), []);
});

void test('stage.fields: only its own fields, from the device that began, and a wrong one ends it', async (t) => {
  const x = bench(t);
  const wrong: [string, string][] = [
    ['code', '1'],
    ['password', ''],
    ['password', 'é'.repeat(513)],
  ];
  for (const [name, value] of wrong) {
    const a = await x.begin();
    await assert.rejects(x.signIns.put(a.stageId, 'username', NAME, OTHER), codeIs('not_found'));
    await assert.rejects(x.signIns.cancel(a.stageId, OTHER), codeIs('not_found'));
    assert.equal(x.stage.stages.size, 1, 'what another device says changes nothing');
    await assert.rejects(x.signIns.put(a.stageId, name, value, DEVICE), codeIs('invalid_argument'));
    isOver(x);
    await assert.rejects(x.signIns.put(a.stageId, 'username', NAME, DEVICE), codeIs('not_found'));
  }
  const a = await x.begin();
  await x.enter(a.stageId);
  await assert.rejects(x.signIns.put(a.stageId, 'password', 'more', DEVICE), codeIs('invalid_argument'));
  isOver(x);
});

void test('fill.other_signature: a signature for anything else types nothing and ends the sign-in', async (t) => {
  const x = bench(t);
  for (const other of [
    { address: 'https://shop.example.org/other' },
    { account: 'acc_01JZ0000000000000000000002' },
    { token: 'x' },
  ]) {
    const a = await x.begin();
    const good = x.body(a, await x.enter(a.stageId));
    assert.throws(() => x.accept({ ...good, ...other }), codeIs('approval_mismatch'));
    await settled();
    isOver(x);
    assert.throws(() => x.accept(good), { code: 'conflict' }, 'the right one comes too late');
  }
  const a = await x.begin();
  const good = x.body(a, await x.enter(a.stageId));
  assert.throws(() => x.accept({ ...good, attempt: 'other' }), codeIs('conflict'));
  assert.throws(() => x.accept(good, OTHER), codeIs('conflict'));
  assert.deepEqual(x.typed, []);
  assert.equal((await x.fill(good)).ok, true, 'what is about another sign-in leaves this one alone');
  assert.throws(() => x.accept(good), codeIs('conflict'));
  assert.equal(x.typed.length, 1);
});

void test('fill.superseded: an account that became another one, or a pause, gets nothing', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  const token = await x.enter(a.stageId);
  x.change('UPDATE accounts SET binding = binding + 1');
  assert.throws(() => x.accept(x.body(a, token)), codeIs('superseded'));
  x.change("INSERT OR REPLACE INTO meta (key, value, created_at) VALUES ('paused', '1', 0)");
  assert.throws(() => x.accept(x.body(a, token)), codeIs('paused'));
  await assert.rejects(x.begin(), codeIs('paused'));
  assert.deepEqual(x.typed, []);
});

void test('stage.ends: after two minutes, a cancel or a stop nothing is left', async (t) => {
  const x = bench(t);
  const late = await x.begin();
  await x.clock.advance(119_999);
  assert.equal(x.stage.stages.size, 1);
  await x.clock.advance(1);
  isOver(x);
  await assert.rejects(x.signIns.put(late.stageId, 'username', NAME, DEVICE), codeIs('not_found'));

  await x.signIns.cancel((await x.begin()).stageId, DEVICE);
  isOver(x);

  await x.enter((await x.begin()).stageId);
  await x.signIns.endAll();
  isOver(x);
  assert.deepEqual(x.rows(), ['over expired', 'over cancelled', 'over cancelled']);
});

const CAUSES: Record<string, [SignInFailure, (x: Bench, stage: string) => unknown]> = {
  'the owner closes the sheet': ['cancelled', (x, stage) => x.signIns.cancel(stage, DEVICE)],
  'everything pauses': ['cancelled', (x) => x.signIns.endAll()],
  'its device is revoked': [
    'cancelled',
    (x) => {
      x.signIns.deviceEnded(DEVICE);
    },
  ],
  'the page or Chrome is gone': [
    'challenge_lost',
    (x) => {
      x.card('lost', 'page');
    },
  ],
  'its time is over': ['expired', (x) => x.clock.advance(300_000)],
  'the account is another one': [
    'account_changed',
    (x) => {
      x.change('UPDATE accounts SET binding = binding + 1');
    },
  ],
};
void test('attempt.halted: whatever ends it, at whichever wait, nothing is typed and there is one outcome', async (t) => {
  for (const [name, [outcome, go]] of Object.entries(CAUSES))
    for (const when of ['looked', 'release', 'given'] as const) {
      const x = bench(t);
      const a = await x.begin();
      const b = x.body(a, await x.enter(a.stageId));
      x.at[when] = () => go(x, a.stageId);
      const done = await x.fill(b);
      const where = `${name}, ${when}`;
      assert.deepEqual(x.typed, [], where);
      assert.deepEqual([done.ok, done.why], [false, outcome], where);
      assert.deepEqual(x.rows(), [`over ${outcome}`], where);
      assert.equal(x.answered, 0, where);
      assert.equal(x.config(), '{}', where);
      isOver(x);
    }
});

void test('attempt.sent: what was sent cannot be taken back, and the page says how it went', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  const b = x.body(a, await x.enter(a.stageId));
  x.at.sent = async () => {
    assert.deepEqual(x.rows(), ['sent null'], 'written before anything goes');
    await assert.rejects(
      x.signIns.cancel(a.stageId, DEVICE),
      (e: XinuError) => e.code === 'conflict' && e.details?.['reason'] === 'sent',
    );
    await assert.rejects(x.begin(), codeIs('conflict'), 'and no other one begins beside it');
  };
  assert.equal((await x.fill(b)).ok, true);
  assert.deepEqual(x.rows(), ['over ok']);
  isOver(x);
});

void test('attempt.out: whatever ends it after it was sent, nobody says that nothing was typed, whatever comes later', async (t) => {
  for (const [name, [, go]] of Object.entries(CAUSES)) {
    if (name === 'the owner closes the sheet') continue;
    const x = bench(t);
    const a = await x.begin();
    const b = x.body(a, await x.enter(a.stageId));
    x.at.sent = async () => {
      await go(x, a.stageId);
      if (name !== 'the account is another one') assert.deepEqual(x.rows(), ['over unconfirmed'], name);
    };
    const done = await x.fill(b);
    assert.deepEqual([done.ok, done.why], [false, 'unconfirmed'], name);
    assert.deepEqual([x.rows(), x.answered, x.config()], [['over unconfirmed'], 0, '{}'], name);
    isOver(x);
  }
  // The same while the site waits for a code.
  for (const [name, [, go]] of Object.entries(CAUSES)) {
    if (name === 'the account is another one') continue;
    const x = bench(t);
    x.page = () => x.asksCode();
    const a = await x.begin();
    await x.fill(x.body(a, await x.enter(a.stageId)));
    await go(x, a.stageId);
    await settled();
    assert.deepEqual([x.rows(), x.gaveUp], [['over unconfirmed'], 1], name);
    isOver(x);
  }
});

void test('attempt.killed: what the last process had under way is over, and is never sent again', (t) => {
  const { store, clock } = tempStore(t);
  const phases = ['waiting', 'released', 'sent', 'code', 'confirm'] as const;
  store.tx((tx) => {
    for (const phase of phases) {
      const row = { id: phase, account: `acc-${phase}`, card: CARD, device: DEVICE, run: null, lease: 'l' };
      insertAttempt(tx, { ...row, document: 'd', binding: 1, stage: `s-${phase}`, endsAt: 9 }, clock.now());
      if (phase !== 'waiting') changeAttempt(tx, phase, { phase });
    }
  });
  // A run that goes on before the start has closed them reads the same.
  const early = phases.map((p) => {
    store.tx((tx) => tx.prepare('UPDATE sign_ins SET card_id = ? WHERE id = ?').run([`crd-${p}`, p]));
    return store.readTx((r) => outcomeFor(r, { card: `crd-${p}` }));
  });
  store.tx((tx) => {
    endLeft(tx, clock.now());
  });
  const read = (): unknown[] =>
    store
      .readTx((r) => r.prepare('SELECT outcome FROM sign_ins ORDER BY rowid').all())
      .map((r) => r['outcome']);
  assert.deepEqual(read(), ['expired', 'expired', 'unconfirmed', 'unconfirmed', 'unconfirmed']);
  assert.deepEqual(early, read());
  assert.throws(
    () => {
      store.tx((tx) => {
        changeAttempt(tx, 'sent', { phase: 'waiting' });
      });
    },
    /one outcome/,
    'the end of one stands',
  );
});

void test('stage.other_device: the new request is looked at before the old one goes, and that one hears of it', async (t) => {
  const x = bench(t);
  const first = await x.begin();
  const token = await x.enter(first.stageId);
  x.opens = { why: 'unsafe_page' };
  await assert.rejects(x.begin('sheet', OTHER), codeIs('conflict'));
  await assert.rejects(x.signIns.begin(ACCOUNT, 'crd_01JZ0000000000000000000009', 'sheet', OTHER), {
    code: 'conflict',
  });
  assert.deepEqual([x.rows(), x.tab.hold], [['waiting null'], 'fill'], 'the first one goes on');

  x.opens = { address: PAGE };
  const second = await x.begin('sheet', OTHER);
  assert.deepEqual(x.rows(), ['over replaced', 'waiting null']);
  assert.equal(x.stage.stages.size, 1);
  const isReplaced = (e: XinuError): boolean => e.details?.['reason'] === 'replaced';
  await assert.rejects(x.signIns.put(first.stageId, 'username', NAME, DEVICE), isReplaced);
  assert.throws(() => x.accept(x.body(first, token)), isReplaced);
  const b = x.body(second, await x.enter(second.stageId, OTHER), false, OTHER);
  assert.equal((await x.fill(b, OTHER)).ok, true);
  isOver(x);
});

void test('fill.repeated: whoever sends the same request again waits for the same work', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  const id = x.accept(x.body(a, await x.enter(a.stageId)));
  let go = (): void => undefined;
  x.at.sent = () => new Promise<void>((r) => (go = r));
  const both = [x.signIns.run(id), x.signIns.run(id)];
  await settled();
  assert.equal(x.signIns.answer(id).why, 'unconfirmed', 'sent, and not known yet');
  go();
  await Promise.all(both);
  await x.signIns.run(id);
  assert.equal(x.signIns.answer(id).ok, true);
  assert.deepEqual([x.typed.length, x.answered], [1, 1]);
});

void test('fill.refused_once: every end has its own sentence and leaves no stage', async (t) => {
  const x = bench(t);
  const said = new Set<string>();
  for (const reason of ['rejected', 'unconfirmed'] as const) {
    x.page = () => no(reason);
    const done = await x.whole();
    assert.deepEqual([done.ok, done.why], [false, reason]);
    said.add(done.words);
    isOver(x);
  }
  x.lock();
  const done = await x.whole();
  assert.equal(done.why, 'host_locked');
  said.add(done.words);
  assert.equal(x.refused, 1, 'the account hears of the clear no alone');
  assert.equal(said.size, 3);
  assert.equal(x.config(), '{}', 'only a sign-in that worked is remembered');
});

void test('fill.to_confirm: a site that shows no name is confirmed by the owner, with one tap, and by nobody else', async (t) => {
  const x = bench(t);
  x.page = () => toConfirm;
  assert.equal((await x.whole()).why, 'to_confirm');
  assert.deepEqual([x.rows(), x.config(), x.answered], [['confirm null'], '{}', 0]);
  x.change('UPDATE accounts SET binding = 4');
  x.card('solved', 'owner', { from: 3, to: 4 });
  assert.deepEqual(x.rows(), ['over ok']);
  assert.deepEqual(JSON.parse(x.config()), { loginUrl: PAGE, flow: FLOW });
  // Nobody else can say it, not in time, and not for an account that became another one meanwhile.
  const claimed = { from: 4, to: 5 };
  const others: Record<string, () => unknown> = {
    'a run that looks': () => {
      x.change('UPDATE accounts SET binding = 5');
      x.card('solved', 'run', claimed);
    },
    'the owner gives up': () => {
      x.card('expired', 'owner');
    },
    'its time': () => x.clock.advance(300_000),
    'another account': () => {
      x.card('solved', 'owner', { from: 5, to: 6 });
    },
    'one that it became right after': () => {
      x.change('UPDATE accounts SET binding = 9');
      x.card('solved', 'owner', claimed);
    },
  };
  for (const [name, go] of Object.entries(others)) {
    x.change("UPDATE accounts SET config = '{}', binding = 4");
    await x.whole();
    await go();
    await settled();
    assert.deepEqual([x.rows().at(-1), x.config()], ['over unconfirmed', '{}'], name);
  }
});

void test('fill.account_changed: an account that became another one while the site answered gets nothing of it', async (t) => {
  for (const claimed of [AS, { from: 4, to: 4 }, null]) {
    const x = bench(t);
    x.page = () => ({ ...ok, claimed: claimed ?? AS });
    // The row is another one: with the first the sign-in was noted for the old one, with the second for the new one.
    if (claimed !== null) x.at.sent = () => x.change('UPDATE accounts SET binding = 4');
    const done = await x.whole();
    assert.equal(done.ok, claimed === null);
    assert.equal(x.answered, claimed === null ? 1 : 0);
    if (claimed !== null) assert.deepEqual([done.why, x.config()], ['unconfirmed', '{}']);
  }
});

void test('fill.code_repeated: an old request hears of its own sign-in, and of no later one', async (t) => {
  const x = bench(t);
  x.page = () => x.asksCode(9);
  await x.whole();
  let first = '';
  for (let i = 0; i < 3; i++) {
    const { stageId } = await x.begin('code');
    first ||= stageId;
    await x.signIns.put(stageId, 'code', '000000', DEVICE);
  }
  assert.equal(x.signIns.answerOf(first, DEVICE)?.why, 'codes_spent');
  x.page = () => ok;
  let meanwhile: FillAnswer | null = null;
  x.at.sent = () => (meanwhile = x.signIns.answerOf(first, DEVICE));
  assert.equal((await x.whole()).ok, true);
  for (const said of [meanwhile, x.signIns.answerOf(first, DEVICE)])
    assert.equal((said as FillAnswer | null)?.why, 'codes_spent');
});

void test('attempt.one_end_in_time: two minutes from the tap, however long the page and the helper take', async (t) => {
  const x = bench(t);
  const start = x.clock.now();
  x.at.open = () => x.clock.advance(60_000);
  x.at.stage = () => x.clock.advance(30_000);
  const a = await x.begin();
  assert.equal(a.until, start + 120_000);
  const b = x.body(a, await x.enter(a.stageId));
  await x.clock.advance(30_000);
  assert.throws(() => x.accept(b), { code: 'conflict' });
  assert.deepEqual([x.rows(), x.typed], [['over expired'], []]);
  isOver(x);
  // A Mac that slept: its time is over, and nobody has been told so yet.
  x.at.open = x.at.stage = () => undefined;
  const c = await x.begin();
  const late = x.body(c, await x.enter(c.stageId));
  x.clock.set(120_000);
  assert.throws(() => x.accept(late), { code: 'conflict' });
  assert.deepEqual([x.rows().at(-1), x.typed], ['waiting null', []]);
  await x.clock.advance(120_000);
  isOver(x);
  x.at.open = () => x.clock.advance(120_000);
  await assert.rejects(x.begin(), (e: XinuError) => e.details?.['reason'] === 'expired');
  isOver(x);
});

void test('stage.second_device: while one takes the place of another, that one is given nothing and takes nothing', async (t) => {
  const taken = (e: XinuError): boolean => e.code === 'conflict' && e.details === undefined;
  // The first one has signed before the second one is looked at whole: that one is refused, and nothing of the first ends.
  const x = bench(t);
  const first = await x.begin();
  const b = x.body(first, await x.enter(first.stageId));
  let id = '';
  x.at.open = () => (id = x.accept(b));
  await assert.rejects(x.begin('sheet', OTHER), taken);
  assert.deepEqual([x.rows(), x.stage.stages.size, x.tab.hold], [['released null'], 1, 'fill']);
  await x.signIns.run(id);
  assert.equal(x.signIns.answer(id).ok, true);
  isOver(x);

  // It signs while the helper makes the stage of the second one, which has taken the place of its own.
  const y = bench(t);
  const older = await y.begin();
  const late = y.body(older, await y.enter(older.stageId));
  y.at.stage = async () => {
    assert.throws(() => y.accept(late), taken);
    await assert.rejects(y.signIns.put(older.stageId, 'username', NAME, DEVICE), taken);
  };
  const second = await y.begin('sheet', OTHER);
  assert.deepEqual(y.rows(), ['over replaced', 'waiting null']);
  // One that fails after that leaves none of the two, for the stage of the older one may be gone.
  y.at.stage = () => {
    y.signIns.deviceEnded(DEVICE);
  };
  await assert.rejects(y.begin(), codeIs('conflict'));
  assert.deepEqual(y.rows(), ['over replaced', 'over cancelled']);
  await assert.rejects(y.signIns.put(second.stageId, 'username', NAME, OTHER), codeIs('not_found'));
  isOver(y);
});

void test('fill.code_typed: a code goes with the first signature, and may be mistyped', async (t) => {
  const x = bench(t);
  await assert.rejects(x.begin('code'), codeIs('conflict'));
  x.page = () => x.asksCode(1);
  assert.equal((await x.whole()).why, 'needs_code');
  assert.equal(x.tab.hold, 'fill', 'it stays dark');
  await assert.rejects(x.begin(), codeIs('conflict'));
  await assert.rejects(x.begin('code', OTHER), codeIs('conflict'));

  // A field that is not taken ends that stage alone: the page still waits.
  const slip = await x.begin('code');
  await assert.rejects(x.signIns.put(slip.stageId, 'code', '', DEVICE), codeIs('invalid_argument'));
  const wrong = await x.begin('code');
  assert.equal((await x.signIns.put(wrong.stageId, 'code', '000000', DEVICE)).result?.why, 'needs_code');
  assert.equal(
    x.signIns.answerOf(wrong.stageId, DEVICE)?.why,
    'needs_code',
    'told again to whoever asks again',
  );
  const right = await x.begin('code');
  assert.equal((await x.signIns.put(right.stageId, 'code', '481516', DEVICE)).result?.ok, true);
  assert.equal(x.signIns.answerOf(right.stageId, DEVICE)?.ok, true);
  assert.equal(x.signIns.answerOf(right.stageId, OTHER), null);
  assert.deepEqual(x.typed.slice(1), [{ code: '000000' }, { code: '481516' }]);
  isOver(x);
});

void test('fill.codes_spent: three codes, and then the owner signs in anew', async (t) => {
  const x = bench(t);
  x.page = () => x.asksCode(9);
  await x.whole();
  for (const why of ['needs_code', 'needs_code', 'codes_spent']) {
    const { stageId } = await x.begin('code');
    assert.equal((await x.signIns.put(stageId, 'code', '000000', DEVICE)).result?.why, why);
  }
  assert.equal(x.gaveUp, 1);
  isOver(x);
});

void test('fill.code_late: from the release a page waits five minutes for its code, and any stage of it can stop it', async (t) => {
  const x = bench(t);
  x.page = () => x.asksCode();
  await x.whole();
  await x.clock.advance(299_999);
  assert.equal(x.gaveUp, 0);
  await x.clock.advance(1);
  assert.equal(x.gaveUp, 1);
  isOver(x);
  await assert.rejects(x.begin('code'), codeIs('conflict'));

  // The sheet knows the stage of the password, and that is enough while no code is there.
  x.page = () => x.asksCode();
  const a = await x.begin();
  assert.equal(a.isNew, true, 'and the owner can begin again');
  await x.fill(x.body(a, await x.enter(a.stageId)));
  await x.signIns.cancel(a.stageId, DEVICE);
  assert.equal(x.gaveUp, 2);
  isOver(x);
  assert.deepEqual(x.rows(), ['over unconfirmed', 'over unconfirmed'], 'the password went both times');
});

void test('attempt.no_value: the row has no login, no token and no address', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  const token = await x.enter(a.stageId);
  await x.fill(x.body(a, token));
  const all = JSON.stringify(x.store.readTx((r) => r.prepare('SELECT * FROM sign_ins').all()));
  for (const it of [NAME, CANARY, token, 'shop.example', '/login']) assert.ok(!all.includes(it));
  // An address with a part that looks like chance may open something by itself, so it is not remembered.
  x.opens = { address: 'https://shop.example.org/login/9f8e7d6c5b4a39281706' };
  await x.whole();
  assert.equal((JSON.parse(x.config()) as { loginUrl: unknown }).loginUrl, null);
});
