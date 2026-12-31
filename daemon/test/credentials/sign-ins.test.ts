import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { FillAnswer, HelperMethod, HelperParams, JsonObject, OwnerSigned } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { type CardEnd, Challenges, type TypedLogin } from '../../src/browser/challenges.ts';
import type { Seen, Site } from '../../src/browser/sites.ts';
import { NO_PAGE, type OpenTab } from '../../src/browser/tabs.ts';
import type { SignInFailure } from '../../src/browser/types.ts';
import { type FillOrder, type Filled, type Released, stepOf } from '../../src/credentials/fill.ts';
import { changeAttempt, endLeft, insertAttempt, outcomeFor } from '../../src/credentials/rows.ts';
import { SignIns, type SignInsParts } from '../../src/credentials/sign-ins.ts';
import { CODES_SPENT, nextOf } from '../../src/credentials/words.ts';
import { XinuError } from '../../src/errors.ts';
import type { Helper } from '../../src/helper/client.ts';
import { sheetLogins } from '../../src/vault/keep.ts';
import { FakeStage, StageRefusal } from '../support/fake-stage.ts';
import { CARD, DEVICE, NO_LABELS, codeIs, tempStore } from '../support/temp-store.ts';

const ACCOUNT = 'acc_01JZ0000000000000000000001';
const OTHER = 'dev_01JZ0000000000000000000009';
const PAGE = 'https://shop.example.org/login';
const NAME = 'canary-robin';
const CANARY = 'canary-7312-Quill';
const FLOW = [stepOf('/login', ['mail', 'pass'])];

const ROBIN = { service: 'https://shop.example.org', principal: 'robin', shown: 'Robin' };
/** The `binding` of the account is 3 at the beginning. A site without a name raises it by one. */
const as = (binding: number, who: Seen['who'] = null): Seen => ({ account: ACCOUNT, binding, who });
const ok: Filled = { result: { ok: true, how: 'owner' }, flow: FLOW, seen: as(3, ROBIN) };
const toConfirm: Filled = { result: { ok: false, reason: 'to_confirm' }, flow: FLOW };
const no = (reason: Exclude<SignInFailure, 'needs_code' | 'to_confirm'>): Filled => ({
  result: { ok: false, reason },
});
/**
 * Where the sign-in waits for something: the page is looked at before a stage and once more, the helper is asked for the
 * stage, for a field and for the login, the login is there, it was sent, the helper is asked to seal it.
 */
type At = 'open' | 'stage' | 'put' | 'looked' | 'release' | 'given' | 'sent' | 'keep';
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
      if (m === 'cred.stage_put') await at.put?.();
      if (m === 'cred.release_for_fill') await at.release?.();
      if (isLocked && m === 'cred.release_for_fill') throw new XinuError('host_locked', 'locked');
      try {
        if (m === 'cred.stage_begin') return stage.begin(p as HelperParams['cred.stage_begin']);
        if (m === 'cred.stage_put') return stage.put(p as HelperParams['cred.stage_put']);
        if (m === 'cred.stage_seal') return stage.seal(p as HelperParams['cred.stage_seal']);
        if (m === 'cred.release_for_fill') return stage.release(p as HelperParams['cred.release_for_fill']);
        if (m === 'cred.stage_keep') {
          await at.keep?.();
          return stage.keep(p as HelperParams['cred.stage_keep']);
        }
        if (m === 'cred.stage_drop') return stage.drop(p as HelperParams['cred.stage_drop']);
      } catch (e) {
        throw e instanceof StageRefusal ? new XinuError(e.code, e.message) : e;
      }
      return assert.fail(m);
    },
  } as unknown as Pick<Helper, 'call'>;
  const site = {
    ...{ account: ACCOUNT, space: 'work', label: 'Shop', origin: 'https://shop.example.org' },
  } as unknown as Site;
  const tab = {
    ...{ id: 'lse_01JZ0000000000000000000001', runId: null, hold: 'owner_sign_in', covered: null },
  } as unknown as OpenTab;
  const typed: Record<string, string>[] = [];
  const bytes: Uint8Array[] = [];
  const x = {
    ...{ clock, store, stage, tab, site, typed, bytes, order, at, gaveUp: 0, answered: 0, refused: 0 },
    audits: [] as JsonObject[],
    lock: () => (isLocked = true),
    /** Whether the page still belongs to the account, and its bot may use it. */
    isTheirs: true,
    /** What the page makes of the login. */
    page: (): Filled => ok,
    cover: null as (() => Promise<void>) | null,
    opens: { address: PAGE } as { address: string } | { why: 'unsafe_page' },
    /** The card that the tab waits for, where a test has real ones. */
    cards: null as Challenges | null,
    cardId: CARD,
    /** Where the code of a sign-in can be read, where a test has that. */
    codes: null as ReturnType<SignInsParts['codes']>,
    /** Whether the vault takes logins in, and whether the owner is still asked about the device. */
    ...{ keeps: false, isHeld: false },
    /** What the page has fields for. */
    asks: ['username', 'password'] as ('username' | 'password')[],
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
    if ('code' in done) return done;
    if (x.cover !== null) await x.cover();
    return over(o, done);
  };
  let last: FillOrder | null = null;
  const audit = { append: (_t: unknown, e: { body: JsonObject }) => void x.audits.push(e.body) };
  const logins = sheetLogins(() => ({ clock, audit, isHeld: () => x.isHeld }));
  const signIns = new SignIns({
    ...{ clock, log: s.log, store: () => store, helper: () => helper },
    audit: () => audit,
    codes: () => x.codes,
    vault: () => (x.keeps ? logins : null),
    fill: {
      open: async () => {
        if ('why' in x.opens) return x.opens;
        order.push('dark');
        tab.hold = 'fill';
        await at.open?.();
        return {
          ...{ dark: { back: 'owner_sign_in' as const }, address: x.opens.address, document: 'doc-1' },
          ...{ fields: x.asks, close: light },
        };
      },
      again: async () => {
        await at.open?.();
        if ('why' in x.opens) return x.opens;
        return { address: x.opens.address, document: 'doc-1', fields: ['username', 'password'] };
      },
      run: (o: FillOrder) => {
        last = o;
        return take(o, () => o.release(x.asks));
      },
    },
    tabOf: (card) => (card === x.cardId && x.cards?.isWaiting(tab.id) !== false ? tab : null),
    siteOf: () => (x.isTheirs ? site : null),
    lighten: light,
    signedIn(tx) {
      x.answered += 1;
      x.cards?.signedIn(tx, tab.id);
    },
    // As the provider of the sites does it.
    claim(tx, { binding: from, who }) {
      const to = who === null ? from + 1 : from;
      const { changes } = tx
        .prepare(
          `UPDATE accounts SET binding = ?, state = 'ok'
           WHERE id = ? AND binding = ? AND paused = 0 AND state <> 'removing'`,
        )
        .run([to, ACCOUNT, from]);
      return Number(changes) === 0 ? null : { from, to };
    },
    refused(tx) {
      x.refused += 1;
      tx.prepare("UPDATE accounts SET state = 'needs_sign_in' WHERE id = ?").run([ACCOUNT]);
    },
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
    signIns.begin(ACCOUNT, x.cardId, from, device);
  const enter = async (id: string, device = DEVICE, password = CANARY, name = NAME): Promise<string> => {
    assert.deepEqual(await signIns.put(id, 'username', name, device), {});
    return (await signIns.put(id, 'password', password, device)).token ?? assert.fail('no token');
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
  const card = (end: CardEnd['end'], by: CardEnd['by'], seen: Seen | null = null): boolean | null =>
    store.tx((r) => signIns.cardEnded(r, { tab: tab.id, end, by, seen }));
  /** What the account says: its state, and which one it is. */
  const stands = (): string => {
    const row = store.readTx((r) => r.prepare('SELECT state, binding FROM accounts').get());
    return `${String(row?.['state'])} ${String(row?.['binding'])}`;
  };
  const more = {
    signIns,
    card,
    begin,
    enter,
    body,
    accept,
    fill,
    whole,
    asksCode,
    config,
    rows,
    change,
    stands,
  };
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

void test('fill.no_right: a signature that comes after a pause, or after the bot lost its right, signs in nobody', async (t) => {
  const x = bench(t);
  const a = await x.begin();
  const token = await x.enter(a.stageId);
  x.change('UPDATE accounts SET paused = 1');
  assert.throws(() => x.accept(x.body(a, token)), codeIs('paused'));
  await assert.rejects(x.begin(), codeIs('paused'));
  x.change('UPDATE accounts SET paused = 0');
  x.isTheirs = false;
  assert.throws(() => x.accept(x.body(a, token)), codeIs('conflict'));
  assert.deepEqual([x.typed, x.audits], [[], []]);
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
  'the owner pauses the account': [
    'account_changed',
    (x) => {
      x.change('UPDATE accounts SET paused = 1');
    },
  ],
  'the account is removed': [
    'account_changed',
    (x) => {
      x.change("UPDATE accounts SET state = 'removing'");
    },
  ],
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
  for (const [name, [outcome, go]] of Object.entries(CAUSES)) {
    if (name === 'the owner closes the sheet') continue;
    const x = bench(t);
    const a = await x.begin();
    const b = x.body(a, await x.enter(a.stageId));
    x.at.sent = async () => {
      await go(x, a.stageId);
      // A row that changed is seen at the next step.
      if (outcome !== 'account_changed') assert.deepEqual(x.rows(), ['over unconfirmed'], name);
    };
    const done = await x.fill(b);
    assert.deepEqual([done.ok, done.why], [false, 'unconfirmed'], name);
    assert.deepEqual([x.rows(), x.answered, x.config()], [['over unconfirmed'], 0, '{}'], name);
    isOver(x);
  }
  // The same while the site waits for a code.
  for (const [name, [outcome, go]] of Object.entries(CAUSES)) {
    if (outcome === 'account_changed') continue;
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
      const row = {
        id: phase,
        account: `acc-${phase}`,
        card: CARD,
        device: DEVICE,
        run: `run-${phase}`,
        lease: 'l',
      };
      insertAttempt(tx, { ...row, document: 'd', binding: 1, stage: `s-${phase}`, endsAt: 9 }, clock.now());
      if (phase !== 'waiting') changeAttempt(tx, phase, { phase });
    }
  });
  // A run that goes on before the start has closed them reads the same.
  const heard = (): unknown[] =>
    phases.map((p) => store.readTx((r) => outcomeFor(r, { run: `run-${p}`, account: `acc-${p}` })));
  const early = heard();
  store.tx((tx) => {
    endLeft(tx, clock.now());
  });
  const read = (): unknown[] =>
    store
      .readTx((r) => r.prepare('SELECT outcome FROM sign_ins ORDER BY rowid').all())
      .map((r) => r['outcome']);
  assert.deepEqual(read(), ['expired', 'expired', 'unconfirmed', 'unconfirmed', 'unconfirmed']);
  assert.deepEqual(
    early,
    [null, null, 'unconfirmed', 'unconfirmed', 'unconfirmed'],
    'what went, and no more',
  );
  assert.deepEqual(heard(), early);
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
    assert.equal(done.next, nextOf(done.why as SignInFailure));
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
  assert.equal(x.card('solved', 'owner', as(3)), true);
  assert.deepEqual(
    [x.rows(), x.stands()],
    [['over ok'], 'ok 4'],
    'and the account says so from the same moment',
  );
  assert.deepEqual(JSON.parse(x.config()), { loginUrl: PAGE, flow: FLOW });
  // Nobody else can say it, not in time, and not for an account that became another one meanwhile.
  const others: Record<string, [boolean | null, string, () => unknown]> = {
    'a run that looks': [false, 'needs_sign_in 4', () => x.card('solved', 'run', as(4))],
    'the owner gives up': [null, 'needs_sign_in 4', () => x.card('expired', 'owner')],
    'its time': [null, 'needs_sign_in 4', () => x.clock.advance(300_000).then(() => null)],
    'another account': [
      false,
      'needs_sign_in 5',
      () => {
        x.change('UPDATE accounts SET binding = 5');
        return x.card('solved', 'owner', as(5));
      },
    ],
    'one that it became right after': [
      false,
      'needs_sign_in 9',
      () => {
        x.change('UPDATE accounts SET binding = 9');
        return x.card('solved', 'owner', as(4));
      },
    ],
    // A Mac that slept: the time is over, and no timer has said so yet. "Done" is then one by hand.
    'its time, before anybody was told': [
      null,
      'needs_sign_in 4',
      () => {
        x.clock.set(300_000);
        return x.card('solved', 'owner', as(4));
      },
    ],
  };
  for (const [name, [decides, account, go]] of Object.entries(others)) {
    x.change("UPDATE accounts SET config = '{}', binding = 4, state = 'needs_sign_in'");
    await x.whole();
    const said = await go();
    await settled();
    const all = [x.rows().at(-1), x.config(), said, x.stands()];
    assert.deepEqual(all, ['over unconfirmed', '{}', decides, account], name);
  }
});

void test('fill.account_changed: an account that became another one while the site answered gets nothing of it', async (t) => {
  for (const seen of [as(3, ROBIN), as(4, ROBIN), null]) {
    const x = bench(t);
    x.page = () => ({ ...ok, seen: seen ?? as(3, ROBIN) });
    // The row is another one: with the first they were seen for the old one, with the second for the new one.
    if (seen !== null) x.at.sent = () => x.change('UPDATE accounts SET binding = 4');
    const done = await x.whole();
    assert.equal(done.ok, seen === null);
    assert.equal(x.answered, seen === null ? 1 : 0);
    if (seen === null) assert.equal(x.stands(), 'ok 3');
    else assert.deepEqual([done.why, x.config(), x.stands()], ['unconfirmed', '{}', 'needs_sign_in 4']);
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
  assert.equal(x.signIns.answerOf(first, DEVICE)?.why, 'unconfirmed');
  x.page = () => ok;
  let meanwhile: FillAnswer | null = null;
  x.at.sent = () => (meanwhile = x.signIns.answerOf(first, DEVICE));
  assert.equal((await x.whole()).ok, true);
  for (const said of [meanwhile, x.signIns.answerOf(first, DEVICE)]) assert.equal(said?.why, 'unconfirmed');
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
  const taken = (e: XinuError): boolean => e.code === 'conflict' && e.details?.['reason'] === 'under_way';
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
  let words = '';
  // The password and the codes went, so nobody says less than that; the sentence says more.
  for (const why of ['needs_code', 'needs_code', 'unconfirmed']) {
    const { stageId } = await x.begin('code');
    const { result } = await x.signIns.put(stageId, 'code', '000000', DEVICE);
    assert.equal(result?.why, why);
    words = result.words;
  }
  assert.equal(words, CODES_SPENT);
  assert.equal(x.gaveUp, 1);
  isOver(x);
});

void test('fill.code_interrupted: the third try counts even when stopped before typing', async (t) => {
  const x = bench(t);
  x.page = () => x.asksCode(9);
  await x.whole();
  for (let i = 0; i < 2; i++) {
    const { stageId } = await x.begin('code');
    assert.equal((await x.signIns.put(stageId, 'code', '000000', DEVICE)).result?.why, 'needs_code');
  }
  const { stageId } = await x.begin('code');
  x.at.given = () => x.signIns.endAll();
  const { result } = await x.signIns.put(stageId, 'code', '000000', DEVICE);
  assert.equal(x.typed.length, 3, 'the password and two codes');
  assert.equal(result?.why, 'unconfirmed');
  assert.equal(result.words, CODES_SPENT);
  assert.match(result.words, /code attempt limit/i);
  await assert.rejects(x.begin('code'), codeIs('conflict'));
  isOver(x);
});

void test('fill.code_restart: a third try left in progress reports the limit after restart', (t) => {
  const x = bench(t);
  x.store.tx((tx) => {
    insertAttempt(
      tx,
      {
        id: 'interrupted',
        account: ACCOUNT,
        card: CARD,
        device: DEVICE,
        run: null,
        lease: x.tab.id,
        document: 'doc-1',
        binding: 3,
        stage: 'third',
        endsAt: x.clock.now() + 60_000,
      },
      x.clock.now(),
    );
    changeAttempt(tx, 'interrupted', { phase: 'code', codes: 3 });
  });
  const before = x.signIns.answerOf('third', DEVICE);
  assert.equal(before?.why, 'unconfirmed');
  assert.match(before.words, /code attempt limit/i);
  x.store.tx((tx) => endLeft(tx, x.clock.now()));
  assert.deepEqual(x.signIns.answerOf('third', DEVICE), before);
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

void test('fill.durable: once the row says that it was sent, no end says that nothing was typed', async (t) => {
  for (const reason of ['unsafe_page', 'no_form', 'new_account', 'cancelled', 'expired'] as const) {
    const x = bench(t);
    // The part that types has lost sight of what it sent.
    x.page = () => no(reason);
    assert.equal((await x.whole()).why, 'unconfirmed', reason);
    assert.deepEqual(x.rows(), ['over unconfirmed'], reason);
    isOver(x);
  }
});

void test('stage.code_twice: while a code is on its way no other stage takes its place, in either order', async (t) => {
  const isBusy = (e: XinuError): boolean => e.code === 'conflict' && e.details?.['reason'] === 'under_way';
  const x = bench(t);
  x.page = () => x.asksCode();
  await x.whole();
  const first = await x.begin('code');
  x.at.put = async () => {
    await assert.rejects(x.begin('code'), isBusy);
  };
  assert.equal((await x.signIns.put(first.stageId, 'code', '481516', DEVICE)).result?.ok, true);
  isOver(x);

  const y = bench(t);
  y.page = () => y.asksCode();
  await y.whole();
  const older = await y.begin('code');
  y.at.stage = async () => {
    await assert.rejects(y.signIns.put(older.stageId, 'code', '481516', DEVICE), isBusy);
  };
  const newer = await y.begin('code');
  assert.equal((await y.signIns.put(newer.stageId, 'code', '481516', DEVICE)).result?.ok, true);
  isOver(y);
});

/** The same with the real card of a run, and what the run is told by it: now, and by a process that saw nothing of it. */
function withCard(t: TestContext, typed: TypedLogin | null = null) {
  const x = bench(t);
  const run = 'run_01JZ0000000000000000000001';
  x.store.tx((r) => {
    r.prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
       VALUES ('thr_01JZ0000000000000000000001', 'primary', 'work', 'Work', 1, ?, '[]', 1)`,
    ).run([JSON.stringify(NO_LABELS)]);
    r.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at)
       VALUES (?, ?, 'thr_01JZ0000000000000000000001', 'primary', 'work', 'owner', 'ask', 1, 'needs_owner', '', 'native', 0, 0, 0, 1)`,
    ).run([run, run]);
  });
  Object.assign(x.tab, { runId: run, space: 'work', address: PAGE });
  let looks: () => Seen | boolean | Promise<Seen | boolean> = () => as(3);
  /** What the account is told of who has signed in. */
  const claims: Seen[] = [];
  const cards = new Challenges({
    ...{ clock: x.clock, store: () => x.store, pin: () => undefined, unpin: () => undefined },
    keep: () => undefined,
    isOver: () => Promise.resolve(looks()),
    claim(r, seen) {
      claims.push(seen);
      const { changes } = r
        .prepare("UPDATE accounts SET binding = binding + 1, state = 'ok' WHERE id = ? AND binding = ?")
        .run([ACCOUNT, seen.binding]);
      return Number(changes) > 0;
    },
  });
  let isFull = false;
  cards.onEnd((r, e) => {
    const decided = x.signIns.cardEnded(r, e);
    if (isFull) throw new XinuError('disk_low', 'the disk is full');
    return decided;
  });
  x.cards = cards;
  x.cardId = cards.signIn(x.tab, x.site, typed).cardId;
  return {
    ...{ x, cards, claims, sees: (fn: typeof looks) => void (looks = fn) },
    /** From here on nothing that is decided with a card can be written. */
    fills: () => void (isFull = true),
    done: () => cards.look(x.tab.id, { asked: 'owner' }),
    /** As the route of the card does it. */
    giveUp() {
      x.store.tx((r) => {
        cards.giveUp(r, x.cardId);
        r.updateCard(x.cardId, { state: 'resolved', resolvedBy: DEVICE });
      });
    },
    /** By its card, which the wait names, after a restart too. */
    heard: () => String(x.store.readTx((r) => outcomeFor(r, { card: x.cardId }))),
    state: () =>
      String(
        x.store.readTx((r) => r.prepare('SELECT state FROM cards WHERE id = ?').get([x.cardId]))?.['state'],
      ),
  };
}

void test('end.pending_look: Give up wins over a late observation of the account', async (t) => {
  const a = withCard(t);
  const seen = Promise.withResolvers<Seen>();
  a.sees(() => seen.promise);
  const pending = a.done();
  a.giveUp();
  seen.resolve(as(3));
  assert.equal(await pending, false);
  assert.equal(a.cards.endOf(a.x.cardId), 'expired');
  assert.deepEqual([a.heard(), a.x.stands()], ['denied', 'needs_sign_in 3']);
});

void test('end.whose_word: the owner confirms the login that code typed there, while nobody else can have signed in', async (t) => {
  const said = async (asked: 'owner' | 'run', isUntouched: (() => boolean) | null): Promise<unknown[]> => {
    const order: string[] = [];
    const a = withCard(
      t,
      isUntouched === null
        ? null
        : {
            attempt: 'act_1',
            isUntouched: () => {
              order.push('asked');
              return Promise.resolve(isUntouched());
            },
          },
    );
    a.sees(() => {
      order.push('looked');
      return as(3);
    });
    assert.equal(await a.cards.look(a.x.tab.id, { asked }), true);
    return [...order, ...a.claims.map((c) => c.attempt)];
  };
  assert.deepEqual(await said('owner', () => true), ['looked', 'asked', 'act_1']);
  assert.deepEqual(await said('owner', () => false), ['looked', 'asked', undefined], 'nobody can tell');
  assert.deepEqual(await said('owner', null), ['looked', undefined], 'the page still asked for a login');
  assert.deepEqual(await said('run', () => true), ['looked', undefined], 'nobody has said anything');
});

void test('end.sheet_after: a login of the sheet takes the place of the one that waited for the owner’s word', async (t) => {
  const x = bench(t);
  x.change(
    `UPDATE accounts SET config = '{"tried":{"item":"itm_1","version":1,"binding":3,"attempt":"act_1"}}'`,
  );
  x.page = () => no('unconfirmed');
  await x.whole();
  assert.equal(x.typed.length, 1);
  assert.equal(x.config().includes('tried'), false);
});

void test('end.one_place: account, attempt, link and card say the same, whoever ends it', async (t) => {
  // The owner's word, for the account that it began with.
  const a = withCard(t);
  a.x.page = () => toConfirm;
  await a.x.whole();
  assert.equal(await a.done(), true);
  assert.deepEqual([a.x.rows(), a.x.stands(), a.state(), a.heard()], [['over ok'], 'ok 4', 'resolved', 'ok']);
  assert.deepEqual(JSON.parse(a.x.config()), { loginUrl: PAGE, flow: FLOW });

  // It became another account meanwhile, and "Done" was seen for that one: nothing of it says that it worked.
  const b = withCard(t);
  b.x.page = () => toConfirm;
  await b.x.whole();
  b.x.change('UPDATE accounts SET binding = 8');
  b.sees(() => as(8));
  assert.equal(await b.done(), false);
  assert.deepEqual(
    [b.x.rows(), b.x.stands(), b.state(), b.heard(), b.x.config(), b.cards.endOf(b.x.cardId)],
    [['over unconfirmed'], 'needs_sign_in 8', 'expired', 'unconfirmed', '{}', 'expired'],
  );

  // Code saw the name. The card is answered with the same commit.
  const c = withCard(t);
  assert.equal((await c.x.whole()).ok, true);
  assert.deepEqual([c.x.stands(), c.state(), c.heard()], ['ok 3', 'resolved', 'ok']);

  // The commit fails: then none of them says anything.
  const d = withCard(t);
  d.x.page = () => toConfirm;
  await d.x.whole();
  d.fills();
  assert.equal(await d.done(), false);
  assert.deepEqual([d.x.rows(), d.x.stands(), d.state()], [['confirm null'], 'needs_sign_in 3', 'open']);
});

void test('end.by_hand: after a login that did not work the owner signs in by hand or gives up, and every reader hears that', async (t) => {
  for (const reason of ['rejected', 'unconfirmed'] as const) {
    const a = withCard(t);
    a.x.page = () => no(reason);
    await a.x.whole();
    assert.deepEqual([a.state(), a.x.stands()], ['open', 'needs_sign_in 3']);
    assert.equal(await a.done(), true);
    assert.deepEqual([a.state(), a.heard(), a.x.stands()], ['resolved', 'ok', 'ok 4'], reason);
    assert.deepEqual(a.x.rows(), [`over ${reason}`], 'what became of the login stands');

    const b = withCard(t);
    b.x.page = () => no(reason);
    await b.x.whole();
    b.giveUp();
    assert.deepEqual([b.state(), b.heard()], ['resolved', reason]);
  }
  // Nothing was sent: then their word is all there is.
  const c = withCard(t);
  c.giveUp();
  assert.equal(c.heard(), 'denied');
  // The time of the login is over, and "Done" comes later: it is one by hand.
  const d = withCard(t);
  d.x.page = () => toConfirm;
  await d.x.whole();
  await d.x.clock.advance(300_000);
  assert.equal(await d.done(), true);
  assert.deepEqual([d.x.rows(), d.heard(), d.x.stands()], [['over unconfirmed'], 'ok', 'ok 4']);
  // The account is another one than the one that was seen, and no login of code's is there: the card stays.
  const e = withCard(t);
  e.sees(() => as(2));
  assert.equal(await e.done(), false);
  assert.deepEqual([e.state(), e.cards.isWaiting(e.x.tab.id)], ['open', true]);
});

void test('end.last_sent: a sheet that was closed later hides no login that went', async (t) => {
  const a = withCard(t);
  const { x } = a;
  x.page = () => no('rejected');
  await x.whole();
  await x.signIns.cancel((await x.begin()).stageId, DEVICE);
  assert.deepEqual(x.rows(), ['over rejected', 'over cancelled']);
  const run = 'run_01JZ0000000000000000000001';
  assert.equal(
    x.store.readTx((r) => outcomeFor(r, { run, account: ACCOUNT })),
    'rejected',
  );
  a.giveUp();
  assert.equal(a.heard(), 'rejected');
  // One that worked after it is the last word.
  const y = withCard(t);
  y.x.page = () => no('rejected');
  await y.x.whole();
  y.x.page = () => ok;
  await y.x.whole();
  assert.equal(y.heard(), 'ok');
});

void test('end.late_cover: a cover that finishes after a stop stays private', async (t) => {
  const x = bench(t);
  const covering = Promise.withResolvers<void>();
  const document = Promise.withResolvers<string>();
  x.cover = async () => {
    x.tab.covered = 'doc-1';
    covering.resolve();
    x.tab.covered = await document.promise;
  };
  const pending = x.whole();
  await covering.promise;
  await x.signIns.endAll();
  assert.equal(x.tab.covered, NO_PAGE);
  document.resolve('doc-9');
  assert.equal((await pending).why, 'unconfirmed');
  assert.equal(x.tab.covered, NO_PAGE);
  assert.equal(x.stands(), 'needs_sign_in 3');
  isOver(x);
});

void test('end.covered: a page on which the owner goes on by hand is never the one that the bot gets', async (t) => {
  const x = bench(t);
  x.at.sent = () => {
    x.tab.covered = 'doc-9';
    x.change('UPDATE accounts SET binding = 4');
  };
  assert.equal((await x.whole()).why, 'unconfirmed');
  assert.equal(x.tab.covered, '');
  const y = bench(t);
  y.at.sent = () => (y.tab.covered = 'doc-9');
  assert.equal((await y.whole()).ok, true);
  assert.equal(y.tab.covered, 'doc-9');
});

/** Who reads codes, and what it was asked. */
function reader(sent: () => Promise<string | null>) {
  const [asked, found] = [[] as string[], [] as string[]];
  const codes: NonNullable<ReturnType<SignInsParts['codes']>> = {
    read: ({ account }) => {
      asked.push(account);
      return sent();
    },
    mark: (code) => `mark of ${code}`,
    find: ({ typed }) => {
      found.push(typed);
      return Promise.resolve();
    },
  };
  return { asked, found, codes };
}

void test('code.fill: a code that may be read goes into the page, and the owner is not asked for it', async (t) => {
  const x = bench(t);
  x.page = () => x.asksCode();
  const r = reader(() => {
    assert.deepEqual(x.rows(), ['code null'], 'only while the site waits for one');
    return Promise.resolve('482913');
  });
  x.codes = r.codes;
  assert.equal((await x.whole()).ok, true);
  assert.deepEqual([x.typed.at(-1), r.asked, r.found], [{ code: '482913' }, [ACCOUNT], []]);
  assert.deepEqual(x.rows(), ['over ok']);
  isOver(x);
});

void test('code.fill: one that does not work is looked for no second time, and the owner types the next', async (t) => {
  const x = bench(t);
  x.page = () => x.asksCode(1);
  const r = reader(() => Promise.resolve('000000'));
  x.codes = r.codes;
  assert.equal((await x.whole()).why, 'needs_code');
  const { stageId } = await x.begin('code');
  assert.equal((await x.signIns.put(stageId, 'code', '482913', DEVICE)).result?.ok, true);
  assert.deepEqual([r.asked.length, r.found], [1, ['mark of 482913']], 'their own code can be looked up');
  isOver(x);
});

void test('code.fill: a stop while the message is looked for types nothing more', async (t) => {
  const x = bench(t);
  x.page = () => x.asksCode();
  const a = await x.begin();
  const r = reader(async () => {
    await x.signIns.cancel(a.stageId, DEVICE);
    return '482913';
  });
  x.codes = r.codes;
  const done = await x.fill(x.body(a, await x.enter(a.stageId)));
  assert.deepEqual([done.ok, done.why, x.typed.length, x.gaveUp], [false, 'unconfirmed', 1, 1]);
  isOver(x);
});

// Kept for the next time (L52a).

/** What the vault has: the item, its version in force, the choice and who it is for. */
const kept = (x: Bench): unknown[] =>
  x.store
    .readTx((r) =>
      r.prepare('SELECT title, version, choice, places, plain, state FROM vault_items ORDER BY rowid').all(),
    )
    .map(({ title, version, choice, places, plain, state }) => [
      ...[title, version, choice, state],
      ...[JSON.parse(String(places)) as unknown, JSON.parse(String(plain)) as unknown],
    ]);
const PLACES = [{ kind: 'site', origin: 'https://shop.example.org' }];
/** The way in that the connection knows, which a later sign-in without the owner needs. */
const way = (x: Bench): unknown => (JSON.parse(x.config()) as { kept?: unknown }).kept;
const again = async (x: Bench, password: string, name = NAME, keep = true): Promise<FillAnswer> => {
  const a = await x.begin();
  return x.fill(x.body(a, await x.enter(a.stageId, DEVICE, password, name), keep));
};
/** The site shows who it is, so the connection stays the same one. */
function keeping(t: TestContext): Bench {
  const x = bench(t);
  x.keeps = true;
  return x;
}

void test('keep.after_ok: a login that worked goes into the vault at "Ask me", with the way in that worked', async (t) => {
  const x = keeping(t);
  const a = await x.begin();
  assert.equal(a.canKeep, true);
  const done = await x.fill(x.body(a, await x.enter(a.stageId), true));
  assert.deepEqual([done.ok, done.kept], [true, true]);
  assert.deepEqual(kept(x), [['Shop', 1, 'ask', 'provisional', PLACES, { user: NAME }]]);
  assert.deepEqual(
    x.order.slice(-2),
    ['cred.stage_keep', 'cred.stage_drop'],
    'sealed before the helper forgets it',
  );
  const { item, ...rest } = way(x) as { item: string };
  assert.deepEqual(rest, { version: 1, loginUrl: PAGE, flow: FLOW });
  assert.match(item, /^itm_/);
  isOver(x);
  assert.equal(JSON.stringify(x.audits).includes(CANARY), false);
  assert.equal(x.signIns.answer(a.attempt).kept, true, 'whoever asks once more hears the same');
});

void test('keep.only_then: without the tick, or when it did not work, nothing is kept', async (t) => {
  const x = keeping(t);
  assert.equal((await x.whole()).kept, undefined);
  for (const why of ['rejected', 'unconfirmed'] as const) {
    x.page = () => no(why);
    assert.equal((await x.whole(true)).kept, undefined, why);
  }
  assert.equal(x.order.includes('cred.stage_keep'), false);
  assert.deepEqual(kept(x), []);
  isOver(x);
});

void test('keep.next_version: a new password is the next version of that login, and another name another login', async (t) => {
  const x = keeping(t);
  await again(x, CANARY);
  assert.equal((await again(x, CANARY)).kept, true, 'the same one is there already');
  assert.equal((await again(x, 'canary-8890-Heron')).kept, true);
  assert.deepEqual(
    kept(x).map((i) => (i as unknown[])[1]),
    [2],
  );
  assert.equal((way(x) as { version: number }).version, 2);
  x.page = () => no('rejected');
  await again(x, 'canary-0001-Wrong');
  assert.deepEqual((kept(x)[0] as unknown[])[1], 2, 'one that the site refuses leaves the older one');
  x.page = () => ok;
  assert.equal((await again(x, 'canary-5512-Finch', 'canary-alex')).kept, true);
  assert.deepEqual(
    kept(x).map((i) => (i as unknown[]).at(-1)),
    [{ user: NAME }, { user: 'canary-alex' }],
  );
});

void test('keep.another_person: a password without a name goes to the login of this connection, and never to one of somebody else', async (t) => {
  const x = keeping(t);
  const item = (): string => (way(x) as { item: string }).item;
  const versions = (): unknown[] =>
    x.store.readTx((r) =>
      r
        .prepare('SELECT id, version FROM vault_items ORDER BY rowid')
        .all()
        .map((i) => [i['id'], i['version']]),
    );
  const alone = async (password: string): Promise<void> => {
    x.asks = ['password'];
    const a = await x.begin();
    const { token } = await x.signIns.put(a.stageId, 'password', password, DEVICE);
    assert.equal((await x.fill(x.body(a, token ?? assert.fail('no token'), true))).kept, true);
  };
  await again(x, CANARY);
  const first = item();
  await alone('canary-8890-Heron');
  assert.deepEqual(versions(), [[first, 2]], 'the connection knows whose it is');

  // Somebody signs in who may be another person: the connection then knows no login (`sites.known_login`).
  x.change("UPDATE accounts SET config = json_remove(config, '$.kept')");
  await alone('canary-5512-Finch');
  const second = item();
  assert.notEqual(second, first);
  assert.deepEqual(versions(), [
    [first, 2],
    [second, 1],
  ]);
  const fields = x.store.readTx((r) =>
    r.prepare('SELECT fields FROM vault_versions WHERE item_id = ?').get([second]),
  );
  const names = (JSON.parse(String(fields?.['fields'])) as { name: string }[]).map((f) => f.name);
  assert.deepEqual(names, ['password'], 'nothing of the one before went along');
});

void test('keep.their_word: at a site without a name it is kept once the owner has said that it is them', async (t) => {
  const x = keeping(t);
  x.page = () => toConfirm;
  const a = await x.begin();
  const answer = await x.fill(x.body(a, await x.enter(a.stageId), true));
  assert.equal(answer.why, 'to_confirm');
  assert.deepEqual(kept(x), []);
  assert.equal(x.card('solved', 'owner', as(3)), true);
  await x.signIns.run(a.attempt);
  assert.equal(x.signIns.answer(a.attempt).kept, true);
  assert.equal(kept(x).length, 1);
  assert.equal(x.stage.stages.size, 0);
});

void test('keep.fails: when the vault cannot take it the owner is signed in, and hears that it was not kept', async (t) => {
  const x = keeping(t);
  x.at.keep = () => {
    throw new XinuError('host_locked', 'locked');
  };
  const done = await x.whole(true);
  assert.deepEqual([done.ok, done.kept], [true, false]);
  // Another one at that very moment: what was sealed belongs to a connection that is no more.
  x.at.keep = () => {
    x.change('UPDATE accounts SET binding = binding + 1');
  };
  x.page = () => ({ ...ok, seen: as(3, ROBIN) });
  assert.deepEqual([(await x.whole(true)).kept, kept(x)], [false, []]);
  isOver(x);
});

void test('keep.held_device: what a device in question gives never takes the place of the one in force', async (t) => {
  const x = keeping(t);
  await again(x, CANARY);
  x.isHeld = true;
  await again(x, 'canary-8890-Heron');
  assert.equal((kept(x)[0] as unknown[])[1], 1);
  assert.equal((way(x) as { version: number }).version, 1);
});

void test('keep.odd_name: a name that is made like a password is shown nowhere', async (t) => {
  const x = keeping(t);
  assert.equal((await again(x, CANARY, 'Kx7#pQz9!mLw')).kept, true);
  assert.deepEqual((kept(x)[0] as unknown[]).at(-1), {});
});
