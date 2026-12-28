import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GrantBody, Subject } from '@xinu/proto';
import { allowedAt } from '../../src/browser/press-gate.ts';
import { epochOf } from '../../src/engine/rows.ts';
import { idMaker } from '../../src/ids.ts';
import { registerSubjectRule } from '../../src/policy/index.ts';
import { putGrant } from '../../src/policy/minting.ts';
import type { ProposedAction } from '../../src/policy/types.ts';
import type { DraftContext } from '../../src/voices/types.ts';
import { sendIfAllowed } from '../../src/voices/ports.ts';
import { turnOn } from '../support/choice.ts';
import { askedOnceRead } from '../support/mail-daemon.ts';
import { signEveryday } from '../support/mandates.ts';
import { newNonce, signerOf } from '../support/signer.ts';
import { type Shown, type XDesk, postings, xDesk } from '../support/x-desk.ts';

// Everybody reads a post, so the owner sees each one before it goes, whatever they have signed for anything else.

const ASKS = 'floor.public_post';
interface Judged {
  answer: string;
  rules: string[];
}

/** The owner signs this on the phone. */
async function signs({ d }: XDesk, kind: string, key: string, value: string): Promise<void> {
  const {
    pendingId = '',
    diffDigest = '',
    policyVersion = 0,
  } = await askedOnceRead(d.phone, [{ kind, key, value }]);
  const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
}

/** As if its voice had learnt from five texts of the owner, so that nothing else holds it back. */
const learnt = ({ d }: XDesk, { draftId }: Shown): void =>
  void d.store.tx((t) =>
    t.prepare("UPDATE drafts SET context = json_set(context, '$.accepted', 5) WHERE id = ?").run([draftId]),
  );

/** What the rules said when the phone prepared it. */
async function judged(x: XDesk, s: Shown): Promise<Judged> {
  const { actionId } = await x.prepare(s);
  const [row] = x.d.rows('SELECT decision FROM actions WHERE id = ?', actionId);
  const { answer, rules } = JSON.parse(String(row?.['decision'])) as {
    answer: string;
    rules: { ruleId: string }[];
  };
  return { answer, rules: rules.map((r) => r.ruleId) };
}

/** The bot asks to send it, and asks once more when its voice has learnt: it stays on its card, and X hears nothing. */
async function staysHome(x: XDesk, text: string): Promise<Shown> {
  const s = await x.draft(text, { goes: true });
  assert.deepEqual([s.state, s.grantMaySend, s.noGrant], ['open', false, 'public']);
  learnt(x, s);
  const [d] = x.d.rows('SELECT run_id FROM drafts WHERE id = ?', s.draftId);
  const by = { runId: String(d?.['run_id']), stepId: '', rev: s.rev, signal: new AbortController().signal };
  assert.deepEqual(await sendIfAllowed()?.(s.draftId, by), {
    notSent: { code: 'needs_approval', why: 'public' },
  });
  assert.deepEqual([x.card(s).state, postings(x.x)], ['open', 0]);
  assert.equal(x.d.rows('SELECT id FROM actions WHERE operation = ?', 'send').length, 0);
  return s;
}

/** A press on a page, as the browser states it. */
async function press(x: XDesk, origin: string, is: string): Promise<Judged> {
  const { d } = x;
  await x.talk([]);
  const [run] = d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1');
  const p: ProposedAction = {
    ...{ runId: String(run?.['id']), stepId: '', tool: 'browser', operation: 'act' },
    ...{ effect: 'external_effect', account: null, machine: 'host', subject: null, risks: [] },
    target: { origin, url: `${origin}/compose/post`, control: 'Post', role: 'button', class: is },
    payload: new TextEncoder().encode('Press the button “Post”'),
  };
  const { answer, rules } = await d.host.port('policy').evaluate(p);
  return { answer, rules: rules.map((r) => r.ruleId) };
}

test('x.asks: the mode that works without asking sends no post, by the interface or by the browser', async (t) => {
  const x = await xDesk(t);
  await signs(x, 'bot_permission', 'primary.mode', 'run_everything');
  const s = await staysHome(x, 'The garden is open on Sunday.');
  // The mode is heard, and does not answer it.
  const byMode = { answer: 'ask', rules: [ASKS, 'mode.run_everything'] };
  assert.deepEqual(await judged(x, s), byMode);

  // The same press goes by this mode anywhere else.
  assert.equal((await press(x, 'https://garden.example.com', 'write')).answer, 'allow');
  const origins = [
    'https://x.com',
    'https://mobile.twitter.com',
    'https://pro.x.com',
    'https://tweetdeck.twitter.com',
    'https://x.com.',
    'https://a.b.x.com.',
  ];
  for (const origin of origins)
    for (const is of ['write', 'unclassified'])
      assert.deepEqual(await press(x, origin, is), byMode, `${origin} ${is}`);
  // One name on X's pages can be on another button tomorrow, so no name there is let through for good.
  for (const origin of origins) assert.deepEqual(allowedAt(origin, ['Post']), []);
  for (const host of ['notx.com', 'x.com.example.org', 'nottwitter.com'])
    assert.deepEqual(allowedAt(`https://${host}`, ['Post']), ['Post']);
  assert.deepEqual(allowedAt('https://garden.example.com', ['Post']), ['Post']);
  assert.equal(postings(x.x), 0);
});

test('x.asks: a signed permission that covers the whole account sends no post', async (t) => {
  // No connector lets anybody permit this. Here one does, so that the permission would cover it.
  const everything = (account: unknown): Subject => ({ kind: 'account', account: String(account) });
  const x = await xDesk(t, {
    rules: () => {
      registerSubjectRule('draft_message', 'send', 'x', ({ account }) => [everything(account)]);
    },
  });
  const { d } = x;
  const { clock } = d.host;
  const signer = signerOf(d.phone.id, d.phone.approve ?? assert.fail('this phone cannot approve'));
  const newId = idMaker(clock);
  const mine = { bot: 'primary', space: 'personal', mandateId: newId('mnd') };
  const now = clock.now();
  d.store.tx((tx) => {
    const body: GrantBody = {
      ...{ v: 1, kind: 'grant', grantId: newId('grt'), tool: 'draft_message', operation: 'send' },
      ...{ ...mine, subject: everything(x.account), binding: 1, epoch: epochOf(tx), scope: 'standing' },
      ...{ coversTainted: true, coversDisclosure: true, issuedAt: now, notAfter: now + 24 * 60 * 60_000 },
      ...{ deviceId: d.phone.id, nonce: newNonce() },
    };
    putGrant(tx, d.host.port('audit'), signer.authority('grant', body), body, now);
    signEveryday(tx, signer, { ...mine, now, newId });
  });
  const s = await staysHome(x, 'The garden is open on Sunday.');
  const { answer, rules } = await judged(x, s);
  assert.deepEqual([answer, rules.includes(ASKS)], ['ask', true], rules.join());
  assert.equal(d.rows('SELECT uses FROM grants')[0]?.['uses'], 0);
});

test('x.asks: full access with every kind of message at "send" sends no post and no answer, and its sheet says so', async (t) => {
  const x = await xDesk(t);
  // No list of this build turns on any sending yet. Here it does, so that what the owner chose for each kind counts.
  const list = x.d.host.port('accessManifest');
  const covers = list.covers.bind(list);
  list.covers = (digest, tool, op, reach) =>
    (tool === 'draft_message' && op === 'send') || covers(digest, tool, op, reach);
  const sheet = list.sheet();
  assert.ok(sheet.off.some((l) => /^Posting on X\. You see each post first/.test(l)));
  assert.ok(!sheet.on.some((l) => /post(?:ing)? on X\b/i.test(l)), 'reading there is all that it turns on');
  await turnOn(x.d);
  const items = ['known', 'wrote_first', 'new', 'group', 'public', 'site'].map((kind) => ({
    kind: 'thing_setting',
    key: `send.${kind}`,
    value: 'send',
  }));
  for (const item of items) {
    const { diff } = await askedOnceRead(x.d.phone, [item]);
    assert.ok(typeof diff === 'string');
    assert.equal(diff.includes('A post on X is not among this'), item.key === 'send.public');
    await signs(x, 'thing_setting', item.key, 'send');
  }
  const s = await staysHome(x, 'The garden is open on Sunday.');
  const { answer, rules } = await judged(x, s);
  assert.deepEqual([answer, rules.includes(ASKS)], ['ask', true], rules.join());

  const question = x.x.add({ by: x.other, text: 'Is there cake?', names: [x.me.id] });
  const reply = await x.draft('There is cake.', { answers: question.id });
  learnt(x, reply);
  const under = await judged(x, reply);
  assert.deepEqual([under.answer, under.rules.includes(ASKS)], ['ask', true], under.rules.join());
  assert.equal(postings(x.x), 0);
});

/** What the draft knows of a question who writes, and of messages that nobody could read. */
const whoAsks = ({ d }: XDesk, { draftId }: Shown): unknown[] => {
  const [row] = d.rows('SELECT context FROM drafts WHERE id = ?', draftId);
  const { asksWho, unread } = JSON.parse(String(row?.['context'])) as DraftContext;
  return [asksWho, unread];
};

test('x.who_asks: a post of its own waits for no unread message, and X is asked for nothing', async (t) => {
  const x = await xDesk(t);
  const before = x.x.requests.length;
  const s = await x.draft('The garden is open.');
  assert.deepEqual(whoAsks(x, s), [undefined, undefined]);
  assert.equal(x.x.requests.length, before);
});

test('x.who_asks: who asks under a post whether a program writes is told to the owner on the card', async (t) => {
  const x = await xDesk(t);
  const names = [x.me.id];
  const asks = x.x.add({ by: x.other, text: 'Am I talking to a bot?', names });
  assert.deepEqual(whoAsks(x, await x.draft('Ask away.', { answers: asks.id })), [asks.text, undefined]);
  const other = x.x.add({ by: x.other, text: 'When do you open?', names });
  assert.deepEqual(whoAsks(x, await x.draft('At nine.', { answers: other.id })), [undefined, undefined]);
  const own = x.x.add({ by: x.me, text: 'Am I talking to a bot?' });
  assert.deepEqual(whoAsks(x, await x.draft('No idea.', { answers: own.id })), [undefined, undefined]);
  assert.equal(postings(x.x), 0);
});
