import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XDrafting } from '../../src/connectors/x/drafting.ts';
import { XinuError } from '../../src/errors.ts';
import { jobs } from '../../src/engine/registry.ts';
import { Visibility } from '../../src/gateway/private.ts';
import { messageOf } from '../../src/gateway/push/words.ts';
import { until } from '../support/model-lab.ts';
import { type XDesk, allows, knowsVoice, postings, xDesk } from '../support/x-desk.ts';

const ASK = 'Am I talking to a bot?';
const ANSWER = 'I write these myself.';

async function question(x: XDesk, text = ASK, goes = false) {
  const post = x.x.add({ by: x.other, text, names: [x.me.id] });
  const draft = await x.draft('Ask away.', { answers: post.id, ...(goes ? { goes: true } : {}) });
  const [row] = x.d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'");
  assert.ok(row !== undefined);
  const id = String(row['id']);
  const answer = () => x.d.phone.change('POST', `/cards/${id}/answer`, { answer: { text: ANSWER } });
  return { post, draft, id, answer };
}
const approved = (x: XDesk) =>
  x.d.rows("SELECT id FROM actions WHERE authorised_by GLOB 'answer:*' AND state = 'approved'").length;

test('x.answer: the push names the public place before a long question', async (t) => {
  const x = await xDesk(t);
  const { id, post } = await question(x, `${'Well '.repeat(54)}${ASK}`);
  const push = x.d.store.readTx((r) =>
    messageOf(r, `card:${id}`, new Visibility(r, x.d.phone.id), () => undefined),
  );
  const body = push?.body ?? '';
  assert.ok([...body].length <= 400);
  for (const word of [`@${x.me.handle}`, 'public', 'X', `@${x.other.handle}`, post.id]) {
    assert.ok(body.includes(word) && body.indexOf(word) < body.indexOf('Well'), body);
  }
});

test('x.answer: a changed question on the draft cannot receive the old answer', async (t) => {
  const x = await xDesk(t);
  const { draft, answer } = await question(x);
  const drafts = x.d.host.port('drafts');
  x.d.store.tx((tx) => {
    const d = drafts.read(tx, draft.draftId);
    drafts.save(tx, { ...d, context: { ...d.context, asksWho: 'Are you a program?' } });
  });
  await assert.rejects(answer(), { code: 'conflict' });
  assert.equal(approved(x), 0);
});

test('x.answer: the same question on a new version needs its own card', async (t) => {
  const x = await xDesk(t);
  const { post, draft, answer } = await question(x);
  const next = x.x.edit(post.id, ASK);
  const drafts = x.d.host.port('drafts');
  x.d.store.tx((tx) => {
    const d = drafts.read(tx, draft.draftId);
    const replyTo = { postId: next.id, author: x.other.handle };
    const shown = { answers: { ...replyTo, text: ASK } };
    const target = { channel: 'x', account: x.account, attachments: [], replyTo };
    drafts.save(tx, { ...d, target, context: { ...d.context, shown } });
  });
  await assert.rejects(answer(), { code: 'conflict' });
  assert.equal(approved(x), 0);
});

test('x.answer: a fresher lookup cannot redirect the typed answer', async (t) => {
  const x = await xDesk(t);
  const { post, answer } = await question(x);
  const changed = x.x.edit(post.id, 'Did you agree to that?');
  await x.draft('Another draft.', { answers: changed.id });
  await answer();
  await until(
    'the answer has been tried',
    () => x.d.rows("SELECT id FROM drafts WHERE context ->> '$.ownAnswer.tried' = 1").length === 1,
  );
  assert.equal(approved(x), 0);
  await x.out();
  assert.equal(postings(x.x), 0);
  const mine = x.cards().find((c) => c.text === ANSWER);
  assert.equal(mine?.x?.answers?.postId, post.id);
  assert.match(mine?.notSent ?? '', /not sent/);
});

test('x.answer: an edit during undo keeps the reply on its card', async (t) => {
  const x = await xDesk(t);
  const { post, answer } = await question(x);
  await answer();
  await until('the owner can still undo', () => approved(x) === 1);
  x.x.edit(post.id, 'Will you come on Monday?');
  await x.out();
  assert.equal(postings(x.x), 0);
  assert.equal(x.cards().find((c) => c.text === ANSWER)?.state, 'open');
});

test('x.answer: the release job buys no repeated reads before or after the answer', async (t) => {
  const x = await xDesk(t);
  knowsVoice(x.d);
  await allows(x.d, x.account);
  const { draft, answer } = await question(x, ASK, true);
  const release = jobs.get('drafts-held') ?? assert.fail('no release job');
  const reads = () => x.x.requests.filter((r) => r.method === 'GET').length;
  const before = reads();
  const paid = x.booked().length;
  x.d.later(6 * 60_000);
  const day = x.d.host
    .port('budget')
    .report()
    .limits.find((l) => l.limit === 'day');
  assert.ok(day);
  // Enough for one lookup with the author's name, and one reply.
  const ceilingMicro = day.spentMicro + 15_000 + 10_000;
  const authority = x.d.phone.own({ kind: 'limit', limit: 'day', ceilingMicro });
  await x.d.phone.change('POST', '/limits/raise', { authority: authority as unknown as JsonObject });
  await release.fn();
  assert.equal(reads(), before);
  await answer();
  await until('the answer was approved', () => approved(x) === 1);
  assert.equal(reads(), before, 'X is not asked during Undo');
  await x.out();
  const after = reads();
  assert.equal(after, before + 1);
  assert.deepEqual(
    x
      .booked()
      .slice(paid)
      .map((b) => b.micro),
    [15_000, 10_000],
  );
  x.d.later(66 * 60_000);
  await release.fn();
  assert.equal(reads(), after);
  assert.equal(x.d.host.port('drafts').get(draft.draftId).context.toGo, undefined);
  assert.equal(postings(x.x), 1);
});

const notice = (x: XDesk): string => {
  const [row] = x.d.rows(
    "SELECT body ->> 'text' AS said FROM cards WHERE kind = 'notice' AND body ->> 'code' = 'answer_not_sent'",
  );
  return typeof row?.['said'] === 'string' ? row['said'] : '';
};

test('x.answer: a missing post before approval is explained on the draft and in the notice', async (t) => {
  const x = await xDesk(t);
  const { answer } = await question(x);
  t.mock.method(XDrafting.prototype, 'build', () =>
    Promise.reject(new XinuError('not_found', 'unavailable')),
  );
  await answer();
  await until('the notice is there', () => notice(x) !== '');
  assert.match(notice(x), /post is no longer available on X/);
  assert.match(x.cards().find((c) => c.text === ANSWER)?.notSent ?? '', /post is no longer available on X/);
  assert.equal(postings(x.x), 0);
});

test('x.answer: a post gone during Undo is explained and the answer stays on its card', async (t) => {
  const x = await xDesk(t);
  const { post, answer } = await question(x);
  x.d.later(6 * 60_000);
  await answer();
  await until('the answer was approved', () => approved(x) === 1);
  post.gone = true;
  await x.out();
  assert.equal(postings(x.x), 0);
  assert.match(notice(x), /post is no longer available on X/);
  assert.match(x.cards().find((c) => c.text === ANSWER)?.notSent ?? '', /post is no longer available on X/);
});

test('x.answer: a quote already verified for the question costs just one read after Undo', async (t) => {
  const x = await xDesk(t);
  const own = x.x.add({ by: x.me, text: 'A word.' });
  const post = x.x.add({ by: x.other, text: ASK, quotes: own.id });
  await x.draft('Ask away.', { answers: post.id });
  const [row] = x.d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'");
  assert.ok(row);
  x.d.later(6 * 60_000);
  const before = x.x.requests.length;
  await x.d.phone.change('POST', `/cards/${String(row['id'])}/answer`, { answer: { text: ANSWER } });
  await until('the answer was approved', () => approved(x) === 1);
  await x.out();
  assert.deepEqual(
    x.x.requests.slice(before).map((r) => r.method),
    ['GET', 'POST'],
  );
  assert.equal(x.x.standing(x.me).at(-1)?.answers, post.id);
});

test('x.answer: a question without a mention or a verified quote cannot be answered through X', async (t) => {
  const x = await xDesk(t);
  const { post, answer } = await question(x);
  await answer();
  await until('the answer was approved', () => approved(x) === 1);
  post.names = [];
  await x.out();
  assert.equal(postings(x.x), 0);
  assert.match(notice(x), /names or quotes you/);
});
