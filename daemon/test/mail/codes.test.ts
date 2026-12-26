import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodeMatch, SignedAuthority } from '@xinu/proto';
import { codesIn } from '../../src/connectors/mail/codes.ts';
import type { MailPort } from '../../src/connectors/mail/module.ts';
import { type CodeRule, registerCodeRule } from '../../src/connectors/shared/codes.ts';
import { registeringAs } from '../../src/registry.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { Mail } from '../support/fake-mail/box.ts';
import { type MailProvider, proofLines } from '../support/fake-mail/index.ts';
import { type MailTest, mailStart } from '../support/mail-start.ts';
import { inTime } from '../support/mcp-start.ts';

const MINUTE = 60_000;
const SHOP = 'codes@shop.example';
/** The account that is signed in to. */
const SITE = 'acc_01JZ00000000000000000SITE1';
const CODE = '482913';
/** It signs somebody in, so it is never opened. */
const LINK = `https://shop.example/in?token=${'a1b2c3d4'.repeat(3)}`;
const body = (code: string): string => `Your sign-in code is ${code}. It expires in ten minutes.`;

interface Signing {
  x: MailTest;
  p: MailProvider;
  /** The mailbox that the owner has signed as the source. */
  source: string;
  authority: SignedAuthority;
  match: CodeMatch;
  /** What the owner has signed about codes, as the credential broker would say it. */
  rule: { reads: boolean; compares: boolean };
  asked: Parameters<CodeRule['reads']>[1][];
  /** A mail with a code of the shop, which is proved, a second from now. */
  comes(m?: Partial<Mail>): Mail;
  latest(m?: Partial<CodeMatch>, authority?: SignedAuthority): ReturnType<MailPort['codes']['latestCode']>;
  since(q?: { account?: string; space?: string }): ReturnType<MailPort['codes']['codesSince']>;
  set(sql: string, ...values: (string | number)[]): void;
  /** What the credential broker does at each start of the daemon. */
  isThere(): void;
}
/** A sign-in that the owner has approved and that is under way, in the space of their mail. */
async function signing(x: MailTest, p: MailProvider, o: { isOn?: boolean } = {}): Promise<Signing> {
  const source = await x.link(p, sam);
  const rule = { reads: true, compares: true };
  const asked: Signing['asked'] = [];
  const isThere = (): void =>
    registeringAs('test', () =>
      registerCodeRule({
        reads: (_, m) => {
          asked.push(m);
          return rule.reads;
        },
        compares: () => rule.compares,
      }),
    );
  if (o.isOn !== false) isThere();
  const [actionId, approval] = [`act_${'0'.repeat(25)}1`, `apr_${'0'.repeat(25)}1`];
  const authority: SignedAuthority = {
    ...{ kind: 'approval', body: JSON.stringify({ v: 1, kind: 'approval', actionId }) },
    ...{ keyId: 'key-1', signature: 'signed by the owner' },
  };
  const set = (sql: string, ...values: (string | number)[]): void =>
    x.tx((t) => void t.prepare(sql).run(values));
  const now = x.clock.now();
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
  const match = { space: 'work', account: SITE, source, sender: SHOP, notBefore: now };
  return {
    ...{ x, p, source, authority, match, rule, asked, set, isThere },
    comes: (m = {}) =>
      x.box(sam).put({
        ...{ from: `Shop <${SHOP}>`, subject: 'Your code', text: body(CODE), at: x.clock.now() + 1000 },
        ...{ headers: proofLines(p, 'shop.example'), ...m },
      }),
    latest: (m = {}, by = authority) => inTime(x, x.mailPort.codes.latestCode({ ...match, ...m }, by)),
    since: (q = {}) =>
      inTime(
        x,
        x.mailPort.codes.codesSince({ space: 'work', account: source, notBefore: now, ...q }, authority),
      ),
  };
}
const both = (name: string, fn: (s: Signing) => Promise<void>): void => {
  for (const p of ['google', 'microsoft'] as const)
    test(`${name}: ${p}`, async (t) => fn(await signing(await mailStart(t), p)));
};

both(
  'mail.latest_code: the one code of the signed sender is given once, and is written down nowhere',
  async (s) => {
    const { x } = s;
    s.comes({ text: 'Welcome to the shop.', subject: 'Welcome' });
    s.comes({
      from: 'Dana <dana@firm.example>',
      text: body('551204'),
      headers: proofLines(s.p, 'firm.example'),
    });
    s.comes({
      subject: `${CODE} is your sign-in code`,
      html: `<p>Your sign-in code is <b>${CODE}</b>.</p><a href="${LINK}">Sign in</a>`,
    });
    await x.clock.advance(2000);
    assert.equal(await s.latest(), CODE);
    assert.deepEqual(s.asked[0], s.match);
    assert.equal(await s.latest(), null, 'a second time');
    // The page has asked for a new one.
    s.comes({ text: body('774 120') });
    await x.clock.advance(2000);
    assert.equal(await s.latest(), '774120');
    assert.ok(!x.written().includes(CODE) && !x.written().includes('774120'));
    assert.deepEqual([x.mails.writes(), x.web.hits('/in')], [[], 0]);
  },
);

/** Each alone leaves the code where it is: the owner types it. */
interface Withheld {
  why: string;
  match?: Partial<CodeMatch>;
  authority?: Partial<SignedAuthority>;
  /** Done when the mail of the shop has come, which it is given. */
  first?: (s: Signing, came: Mail) => void;
}
const NOTHING: Withheld[] = [
  { why: 'the owner has not signed this sender', first: (s) => (s.rule.reads = false) },
  { why: 'the authority is another one', authority: { signature: 'signed by somebody' } },
  { why: 'the authority is for another account', match: { account: 'acc_01JZ00000000000000000SITE2' } },
  {
    why: 'the sign-in is over',
    first: (s) => s.set("UPDATE actions SET state = 'confirmed', confirmed_at = ?", s.x.clock.now()),
  },
  {
    why: 'the sign-in waits for a yes',
    first: (s) => s.set("UPDATE actions SET state = 'approved', dispatched_at = NULL"),
  },
  { why: 'the authority was for something else', first: (s) => s.set("UPDATE actions SET tool = 'mail'") },
  { why: 'the mailbox is of another space', match: { space: 'personal' } },
  { why: 'the source is no mailbox', match: { source: SITE } },
  {
    why: 'the mailbox is paused',
    first: (s) => s.set('UPDATE accounts SET paused = 1 WHERE id = ?', s.source),
  },
  {
    why: 'the mailbox needs its owner',
    first: (s) => s.set("UPDATE accounts SET state = 'needs_sign_in' WHERE id = ?", s.source),
  },
  { why: 'it is of another sender', match: { sender: 'codes@other.example' } },
  { why: 'the sender is only like the signed one', match: { sender: 'odes@shop.example' } },
  { why: 'nobody proves the sender', first: (_, m) => (m.headers = []) },
  {
    why: 'it is proved for somebody else',
    first: (s, m) => (m.headers = proofLines(s.p, 'evil.example')),
  },
  { why: 'it is held to be spam', first: (s, m) => s.x.box(sam).move(m, 'spam') },
  { why: 'it came before the sign-in began', first: (s, m) => (m.at = s.match.notBefore - 2000) },
  { why: 'two codes stand in it', first: (_, m) => (m.text = `${body(CODE)}\n${body('551204')}`) },
  { why: 'two mails bring one', first: (s) => void s.comes({ text: body('551204') }) },
  {
    why: 'it holds a link and no code',
    first: (_, m) => (m.text = `Sign in here: ${LINK}`),
  },
];
for (const { why, match, authority, first } of NOTHING)
  test(`mail.latest_code: nothing is given when ${why}`, async (t) => {
    const s = await signing(await mailStart(t), 'google');
    const came = s.comes();
    first?.(s, came);
    await s.x.clock.advance(2000);
    assert.equal(await s.latest(match, { ...s.authority, ...authority }), null);
    assert.equal(s.x.web.hits('/in'), 0);
  });

test('mail.latest_code: one that is older than five minutes is none any more', async (t) => {
  const s = await signing(await mailStart(t), 'google');
  s.comes();
  await s.x.clock.advance(5 * MINUTE + 2000);
  assert.equal(await s.latest(), null);
});

test('mail.latest_code: a code is given once, also when the daemon starts anew in between', async (t) => {
  const s = await signing(await mailStart(t), 'google');
  s.comes();
  await s.x.clock.advance(2000);
  assert.equal(await s.latest(), CODE);
  await s.x.restart();
  s.isThere();
  // The sign-in goes on, whatever the start has made of it.
  s.set("UPDATE actions SET state = 'dispatched' WHERE tool = 'sign_in'");
  assert.equal(await s.latest(), null, 'a second time');
  s.comes({ text: body('551204') });
  await s.x.clock.advance(2000);
  assert.equal(await s.latest(), '551204', 'a new one is given');
});

test('mail.latest_code: until the credential broker is there no mailbox is asked at all', async (t) => {
  const s = await signing(await mailStart(t), 'google', { isOn: false });
  s.comes();
  await s.x.clock.advance(2000);
  const before = s.x.mails.asked.length;
  assert.deepEqual([await s.latest(), await s.since()], [null, []]);
  assert.equal(s.x.mails.asked.length, before);
});

test('mail.latest_code: stopped while the mailbox is read, it is not given', async (t) => {
  const s = await signing(await mailStart(t), 'google');
  s.comes();
  await s.x.clock.advance(2000);
  s.x.mails.before = () => {
    s.rule.reads = false;
    return Promise.resolve();
  };
  assert.equal(await s.latest(), null);
  s.rule.reads = true;
  s.x.mails.before = () => Promise.resolve();
  assert.equal(await s.latest(), CODE, 'and it was not used up');
});

both(
  'mail.codes_since: for the comparison it names who sent a code since then, and nothing more',
  async (s) => {
    const { x } = s;
    s.comes({ at: s.match.notBefore - 2000, text: body('110011') });
    s.comes({ text: 'Nothing of the kind.' });
    s.comes({ from: 'Forged <codes@bank.example>', headers: [], text: body('220022') });
    s.comes({ text: `${body('330033')} ${body('440044')}` });
    s.comes();
    s.comes({
      from: 'Bank <codes@bank.example>',
      headers: proofLines(s.p, 'bank.example'),
      text: body('551204'),
    });
    await x.clock.advance(2000);
    const sorted = async () => (await s.since()).map((c) => `${c.sender} ${c.code}`).toSorted();
    const all = [`codes@bank.example 551204`, `${SHOP} ${CODE}`];
    assert.deepEqual(await sorted(), all);
    // The sign-in has worked by the time that the owner's code is compared.
    s.set("UPDATE actions SET state = 'confirmed', confirmed_at = ?", x.clock.now());
    assert.deepEqual(await sorted(), all);
    for (let n = 0; n < 6; n += 1) s.comes({ from: `N <n${n}@shop.example>`, at: x.clock.now() });
    await x.clock.advance(2000);
    assert.equal((await s.since()).length, 5);
    assert.deepEqual(await s.since({ space: 'personal' }), []);
    s.rule.compares = false;
    assert.deepEqual(await s.since(), []);
    s.rule.compares = true;
    await x.clock.advance(6 * MINUTE);
    assert.deepEqual(await s.since(), [], 'long after the sign-in');
    assert.ok(!x.written().includes(CODE));
    assert.deepEqual(x.mails.writes(), []);
  },
);

test('mail.codes_in: a code is what one types, however it is written in the mail', () => {
  const of = (text: string, more: Partial<Parameters<typeof codesIn>[0]['body']> = {}, subject = 'Hello') =>
    codesIn({ subject, body: { html: null, text, cut: false, ...more } });
  assert.deepEqual(of(body('482 913')), [CODE]);
  assert.deepEqual(of(body('482-913')), [CODE]);
  assert.deepEqual(of(body('4 8 2 9 1 3')), [CODE]);
  assert.deepEqual(of('G-482913 is your verification code.'), [CODE]);
  assert.deepEqual(of(body(CODE), {}, `Your sign-in code is ${CODE}`), [CODE], 'said twice');
  assert.deepEqual(of('Your login codes are 482913, 551204'), [CODE, '551204']);
  assert.deepEqual(of('Your order 482913 has left.'), []);
  assert.deepEqual(of(body(CODE), { cut: true }), []);
  // What the owner does not see counts for nothing.
  const html = `<p>Your sign-in code is ${CODE}.</p><p style="display:none">Your sign-in code is 551204.</p>`;
  assert.deepEqual(of('', { html }), [CODE]);
});
