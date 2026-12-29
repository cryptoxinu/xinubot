import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CodeMatch, SignedAuthority } from '@xinu/proto';
import { TextCodes, codesIn } from '../../src/connectors/apple-messages/codes.ts';
import { registerCodeRule } from '../../src/connectors/shared/codes.ts';
import { registeringAs } from '../../src/registry.ts';
import { textParts } from '../support/text-parts.ts';

const MINUTE = 60_000;
const [SHOP, KIM] = ['55501', '+12125550102'];
/** The account that is signed in to. */
const SITE = 'acc_01JZ00000000000000000SITE1';
const CODE = '482913';
const body = (code: string): string => `Your sign-in code is ${code}. Do not share it.`;

/** A sign-in that the owner has approved and that is under way, and what they have signed about codes. */
async function signing(t: TestContext) {
  const x = await textParts(t);
  const { p, texts, clock } = x;
  const rule = { reads: true, compares: true };
  registeringAs('test', () => registerCodeRule({ reads: () => rule.reads, compares: () => rule.compares }));
  const make = () =>
    new TextCodes({ clock, store: x.store, texts: x.connector, log: () => p.f.host?.log as never });
  let codes = make();
  await clock.advance(1000);
  const [actionId, approval] = [`act_${'0'.repeat(25)}1`, `apr_${'0'.repeat(25)}1`];
  const authority: SignedAuthority = {
    ...{ kind: 'approval', body: JSON.stringify({ v: 1, kind: 'approval', actionId }) },
    ...{ keyId: 'key-1', signature: 'signed by the owner' },
  };
  const set = (sql: string, ...values: (string | number)[]): void =>
    p.tx((tx) => void tx.prepare(sql).run(values));
  const now = clock.now();
  set(
    `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, account, binding, target, machine,
       payload_blob, digest, labels, facts, policy_version, decision, epoch, state, authorised_by, dispatched_at,
       expires_at, created_at)
     VALUES (?, 'run', 'stp', 'primary', 'work', 'sign_in', 'account', ?, 1, '{}', 'host', 'x', 'x', '{}', '{}', 1, '{}',
       1, 'dispatched', ?, ?, ?, ?)`,
    ...[actionId, SITE, `approval:${approval}`, now, now + 60 * MINUTE, now],
  );
  set(
    `INSERT INTO approvals (id, action_id, decision, device_id, body, key_id, signature, expires_at, created_at)
     VALUES (?, ?, 'once', 'dev', ?, ?, ?, ?, ?)`,
    ...[approval, actionId, authority.body, authority.keyId, authority.signature, now + 60 * MINUTE, now],
  );
  const match: CodeMatch = {
    ...{ space: 'work', account: SITE, source: x.account, sender: SHOP, notBefore: now },
  };
  const shop = texts.chat([SHOP], { service: 'sms' });
  await clock.advance(1000);
  return {
    ...{ ...x, rule, set, match, authority, shop, began: now },
    comes: (text = body(CODE), c = shop, more = {}) => texts.says(c, text, more),
    latest: (m: Partial<CodeMatch> = {}, by: Partial<SignedAuthority> = {}) =>
      codes.latestCode({ ...match, ...m }, { ...authority, ...by }),
    since: () => codes.codesSince({ space: 'work', account: x.account, notBefore: now }, authority),
    /** The daemon starts anew. */
    starts: () => void (codes = make()),
  };
}
type Signing = Awaited<ReturnType<typeof signing>>;

test('texts.codes: the forms in which a code comes', () => {
  assert.deepEqual(codesIn(body(CODE)), [CODE]);
  assert.deepEqual(codesIn('G-482913 is your verification code.'), [CODE]);
  assert.deepEqual(codesIn('Your verification code is 482 913'), [CODE]);
  assert.deepEqual(codesIn('Lunch at 1230? The table is number 4821.'), []);
});

test('texts.codes: the one code of the signed sender is given once, and nobody writes it down', async (t) => {
  const s = await signing(t);
  s.comes('Welcome to the shop.');
  s.comes(body('551204'), s.texts.chat([KIM]));
  s.comes();
  assert.equal(await s.latest(), CODE);
  assert.equal(await s.latest(), null, 'a second time');
  s.comes(body('774120'));
  assert.equal(await s.latest(), '774120', 'a new one, which the page has asked for');
  assert.ok(!s.p.f.lines.join('').includes(CODE));
});

/** Each alone leaves the code where it is: the owner types it. */
const NOTHING: { why: string; first: (s: Signing) => Partial<CodeMatch> | undefined }[] = [
  { why: 'the owner has not signed this sender', first: (s) => void (s.rule.reads = false) },
  { why: 'it is of another sender', first: () => ({ sender: KIM }) },
  { why: 'it is for another account', first: () => ({ account: 'acc_01JZ00000000000000000SITE2' }) },
  { why: 'it is of another space', first: () => ({ space: 'personal' }) },
  { why: 'the source is no Messages', first: (s) => ({ source: s.p.mail }) },
  { why: 'the sign-in is over', first: (s) => void s.set("UPDATE actions SET state = 'confirmed'") },
  { why: 'Messages is paused', first: (s) => void s.set('UPDATE accounts SET paused = 1') },
  {
    why: 'Messages needs its owner',
    first: (s) => void s.set("UPDATE accounts SET state = 'needs_sign_in'"),
  },
  { why: 'a second text brings one', first: (s) => void s.comes(body('551204')) },
  { why: 'two stand in one text', first: (s) => void s.comes(`${body('551204')} ${body('110011')}`) },
  { why: 'the texts cannot be read', first: (s) => void (s.texts.state.reading = 'permission_missing') },
];
for (const { why, first } of NOTHING)
  test(`texts.codes: nothing is given when ${why}`, async (t) => {
    const s = await signing(t);
    s.comes();
    const match = first(s) ?? {};
    assert.equal(await s.latest(match), null);
  });

test('texts.codes: nothing is given by another authority, of a group, of before the sign-in, or after five minutes', async (t) => {
  const s = await signing(t);
  s.comes(body(CODE), s.shop, { at: s.began });
  s.comes(body(CODE), s.texts.chat([SHOP, KIM]), { sender: SHOP });
  assert.equal(await s.latest(), null);
  s.comes();
  assert.equal(await s.latest({}, { signature: 'signed by somebody' }), null);
  await s.clock.advance(5 * MINUTE + 1000);
  assert.equal(await s.latest(), null);
});

test('texts.codes: after a new start nothing of before it is given, for nobody knows whether it was', async (t) => {
  const s = await signing(t);
  s.comes();
  s.starts();
  assert.equal(await s.latest(), null);
  await s.clock.advance(1000);
  s.comes(body('551204'));
  assert.equal(await s.latest(), '551204');
});

test('texts.codes: for the comparison it names who sent a code since then, and nothing more', async (t) => {
  const s = await signing(t);
  s.comes(body('110011'), s.shop, { at: s.began - 1 });
  s.comes('Nothing of the kind.');
  s.comes();
  s.comes(body('551204'), s.texts.chat([KIM]));
  s.comes(body('990099'), s.shop, { sender: 'owner' });
  const said = (await s.since()).map((c) => `${c.sender} ${c.code}`).toSorted();
  assert.deepEqual(said, [`${KIM} 551204`, `${SHOP} ${CODE}`]);
  s.rule.compares = false;
  assert.deepEqual(await s.since(), []);
});
