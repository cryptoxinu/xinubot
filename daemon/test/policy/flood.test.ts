import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { CardKind, CardRecord, Json } from '@xinu/proto';
import { type CardAnswer, acknowledged, cardAnswers } from '../../src/gateway/ports.ts';
import { reply, send } from '../fakes/fixture-tools.ts';
import { type AtWork, rest } from '../support/engine-start.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';
import { settled } from '../support/race.ts';
import type { ProposedAction } from '../../src/policy/types.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const HOUR = 60 * 60_000;

/** The owner taps something on a card, as the gateway passes it on. */
function tap(p: PolicyTest, cardId: string, answer: Json): ReturnType<CardAnswer> {
  return p.tx((t) => {
    const row = t.prepare('SELECT * FROM cards WHERE id = ?').get([cardId]);
    assert.ok(row !== undefined);
    const card = {
      ...{ id: cardId, threadId: row['thread_id'], runId: row['run_id'], kind: row['kind'] },
      ...{ state: row['state'], body: JSON.parse(String(row['body'])) as Json, createdBy: row['created_by'] },
    } as unknown as CardRecord;
    const fn = cardAnswers.get(row['kind'] as CardKind);
    assert.ok(fn !== undefined);
    const result = fn(t, card, answer, p.context());
    if (result === 'final') t.updateCard(cardId, { state: 'resolved', resolvedBy: p.phone.deviceId });
    return result;
  });
}
/** The gateway's two steps for an `ack`, in its one transaction. */
const acknowledge = (p: PolicyTest, cardId: string): void =>
  p.tx((t) => {
    t.updateCard(cardId, { state: 'resolved', resolvedBy: p.phone.deviceId });
    const row = t.prepare('SELECT * FROM cards WHERE id = ?').get([cardId]);
    const body = JSON.parse(String(row?.['body'])) as { code?: string };
    acknowledged.get(body.code ?? '')?.(t, { id: cardId, kind: 'notice', body } as unknown as CardRecord);
  });

let n = 0;
/** One more reply to one more thread, asked for. */
const ask = (p: PolicyTest, w: AtWork) => p.propose(w.ctx, send(reply(p.mail, `th-${++n}`), `Text ${n}`));
const waitFor = (p: PolicyTest, ref: string, ms = HOUR) =>
  ({ state: 'needs_owner', needs: 'approval', ref, until: p.clock.now() + ms }) as const;
const notices = (p: PolicyTest): { id: string; state: string; text: string }[] =>
  p
    .cards('notice')
    .filter((c) => c.body['code'] === 'approval_flood')
    .map(({ id, state, body }) => ({ id, state, text: body['text'] as string }));

test('approval.flood', async (t) => {
  await t.test('the eleventh in a run', async (t) => {
    const p = await policyStart(t);
    p.known(p.mail, 'sam@known.example');
    const w = await p.atWork();
    for (let i = 0; i < 10; i++) assert.ok('cardId' in ((await ask(p, w)).outcome ?? {}));
    const { outcome, action } = await ask(p, w);
    const [notice] = notices(p);
    assert.deepEqual(outcome, { held: 'flood', noticeCard: notice?.id });
    assert.equal(p.cards('approval').length, 10);
    assert.equal(p.events('approval.requested').length, 10);
    assert.equal(action?.state, 'proposed');
    assert.match(notice?.text ?? '', /1 more waits/);
    await ask(p, w);
    assert.equal(notices(p).length, 1);
    assert.match(notices(p)[0]?.text ?? '', /2 more wait\b/);
    // A second call for one of the first ten is no new card and no new event, and one of the held stays held.
    const asked = p.cards('approval')[3];
    const again = (id: string) =>
      p.port('gate').requestApproval({ ...send(reply(p.mail)), actionId: id } as unknown as ProposedAction);
    const first = await again(asked?.body['actionId'] as string);
    assert.equal('cardId' in first ? first.cardId : null, asked?.id);
    assert.ok('held' in (await again(action.id)));
    assert.deepEqual([p.cards('approval').length, p.events('approval.requested').length], [10, 10]);
    assert.equal(notices(p).length, 1);
    const run = await w.end(waitFor(p, action.id));
    assert.deepEqual([run.state, run.needs], ['needs_owner', 'approval']);
    // Other runs go on.
    const other = await p.atWork();
    assert.ok('cardId' in ((await ask(p, other)).outcome ?? {}));
  });

  await t.test('the thirty-first in an hour', async (t) => {
    const p = await policyStart(t);
    p.known(p.mail, 'sam@known.example');
    for (let run = 0; run < 3; run++) {
      const w = await p.atWork();
      for (let i = 0; i < 10; i++) assert.ok('cardId' in ((await ask(p, w)).outcome ?? {}));
      await w.end();
    }
    const w = await p.atWork();
    const { outcome } = await ask(p, w);
    assert.ok(outcome !== null && 'held' in outcome);
    assert.equal(
      p.read((r) => r.prepare('SELECT run_id FROM cards WHERE id = ?').get([outcome.noticeCard]))?.['run_id'],
      null,
    );
    assert.equal(p.cards('approval').length, 30);
  });
});

test('approval.flood_release', async (t) => {
  const start = async (t: Parameters<typeof policyStart>[0], more: number) => {
    const p = await policyStart(t);
    p.known(p.mail, 'sam@known.example');
    const w = await p.atWork();
    const held: string[] = [];
    for (let i = 0; i < 10 + more; i++) {
      const { action, outcome } = await ask(p, w);
      if (outcome !== null && 'held' in outcome) held.push(action?.id ?? '');
    }
    assert.equal(held.length, more);
    await w.end(waitFor(p, held[0] ?? ''));
    return { p, w, held };
  };
  const shown = (p: PolicyTest): string[] =>
    p
      .read((r) => r.prepare("SELECT action_id FROM cards WHERE kind = 'approval' ORDER BY id").all())
      .map((c) => String(c['action_id']));

  await t.test('only the owner makes the held cards', async (t) => {
    const { p, w, held } = await start(t, 13);
    // Neither time, nor a restart, nor a change of the card releases anything.
    await p.clock.advance(5 * 60_000);
    await p.crash();
    const [first] = notices(p);
    assert.ok(first !== undefined);
    p.tx((t) => t.updateCard(first.id, { body: { code: 'approval_flood', text: 'All', actions: ['ack'] } }));
    await rest();
    assert.equal(shown(p).length, 10);

    acknowledge(p, first.id);
    await rest();
    assert.deepEqual(shown(p).slice(10), held.slice(0, 10));
    assert.equal(p.events('approval.requested').length, 20);
    const next = notices(p).filter((c) => c.state === 'open');
    assert.equal(next.length, 1);
    assert.match(next[0]?.text ?? '', /3 more wait\b/);
    acknowledge(p, next[0]?.id ?? '');
    await rest();
    assert.deepEqual(shown(p).slice(10), held);

    // Being shown approves nothing: the run goes on when the owner has decided.
    assert.equal(p.run(w.run.id).state, 'needs_owner');
    p.decide(held[0] ?? '', 'once');
    await rest();
    assert.equal(p.worker.seen.at(-1)?.resumed?.by, 'decision');
    assert.deepEqual(p.service.done, []);
  });

  await t.test('the answer and what it releases are one thing', async (t) => {
    const { p, held } = await start(t, 2);
    const notice = notices(p)[0]?.id ?? '';
    const blob = p.action(held[1] ?? '').payloadBlob;
    rmSync(join(p.f.dir.blobs, blob), { force: true });
    // One of the cards cannot be drawn: none is there, and the summary still waits for an answer.
    assert.throws(() => acknowledge(p, notice));
    await rest();
    assert.deepEqual([shown(p).length, notices(p).map((c) => c.state)], [10, ['open']]);
  });

  await t.test('a pause and its end', async (t) => {
    const { p, held } = await start(t, 2);
    await p.port('engine').pause('owner');
    await p.port('engine').resume('owner');
    await rest();
    assert.equal(shown(p).length, 10);
    assert.deepEqual(
      held.map((id) => p.action(id).state),
      ['superseded', 'superseded'],
    );
    acknowledge(p, notices(p)[0]?.id ?? '');
    await rest();
    assert.equal(shown(p).length, 10);
  });

  await t.test('one that expires while it is held', async (t) => {
    const { p, held } = await start(t, 2);
    await p.clock.advance(HOUR);
    await rest();
    assert.deepEqual(
      held.map((id) => p.action(id).state),
      ['expired', 'expired'],
    );
    assert.equal(p.worker.seen.at(-1)?.resumed?.by, 'expired');
    const [notice] = notices(p);
    assert.match(notice?.text ?? '', /None waits now/);
    acknowledge(p, notice?.id ?? '');
    await rest();
    assert.equal(shown(p).length, 10);
  });

  await t.test('an answer that a crash held back', async (t) => {
    const { p, held } = await start(t, 1);
    const notice = notices(p)[0]?.id ?? '';
    await p.clock.advance(1000);
    // The commit is there, and what comes after it is not.
    await p.crash((db) => {
      db.prepare("UPDATE cards SET state = 'resolved', resolved_by = ? WHERE id = ?").run(
        p.phone.deviceId,
        notice,
      );
    });
    assert.deepEqual(shown(p).slice(10), held);
  });
});

/** An approval that nobody has answered within its hour. */
async function expired(t: Parameters<typeof policyStart>[0], intentId?: string) {
  const p = await policyStart(t);
  p.known(p.mail, 'sam@known.example');
  const w = await p.atWork();
  const { action } = await p.propose(w.ctx, {
    ...send(reply(p.mail)),
    ...(intentId === undefined ? {} : { intentId }),
  });
  const id = action?.id ?? '';
  await w.end(waitFor(p, id));
  await p.clock.advance(HOUR);
  await rest();
  assert.deepEqual([p.action(id).state, p.card(id).state], ['expired', 'expired']);
  return { p, w, id, cardId: p.card(id).id };
}
const AGAIN = { action: 'ask_again' };

test('approval.ask_again', async (t) => {
  await t.test('an hour later', async (t) => {
    const { p, id, cardId } = await expired(t);
    await p.clock.advance(HOUR);
    assert.equal(tap(p, cardId, AGAIN), 'final');
    await rest();
    const [, second, ...more] = p.cards('approval');
    assert.deepEqual(more, [], 'one card');
    const made = p.read((r) => r.prepare('SELECT count(*) AS n FROM actions').get([]));
    assert.deepEqual([made?.['n'], p.events('approval.requested').length], [2, 2], 'and one action');
    const next = second?.body['actionId'] as string;
    assert.notEqual(next, id);
    const [a, b] = [p.action(id), p.action(next)];
    assert.deepEqual([b.state, b.intentId, b.digest], ['proposed', a.intentId, a.digest]);
    assert.deepEqual([a.state, b.expiresAt - p.clock.now()], ['expired', HOUR]);
    assert.throws(() => p.decide(id, 'once'), { code: 'approval_expired' });
    // Asked for by a tap, allowed by a signature, and sent by nobody but the run.
    assert.deepEqual(p.service.done, []);
    p.decide(next, 'once');
    assert.equal(p.action(next).state, 'approved');
  });
  await t.test('25 hours later', async (t) => {
    const { p, cardId } = await expired(t);
    await p.clock.advance(24 * HOUR + 1);
    assert.throws(() => tap(p, cardId, AGAIN), { code: 'approval_expired' });
    assert.equal(p.cards('approval').length, 1);
  });
  await t.test('when a rule now refuses it', async (t) => {
    const { p, cardId } = await expired(t);
    p.item('thing_setting', '*/*/fixture_send.send', 'block');
    assert.throws(() => tap(p, cardId, AGAIN), { code: 'policy_blocked' });
    assert.equal(p.cards('approval').length, 1);
  });
  await t.test('under a grant that came since', async (t) => {
    // It is on a card, so it waits for the owner all the same.
    const { p, id, cardId } = await expired(t);
    const { subject } = p.action(id).facts;
    assert.ok(subject !== null);
    p.grant({ tool: 'fixture_send', operation: 'send', subject });
    tap(p, cardId, AGAIN);
    const next = p.cards('approval')[1];
    assert.deepEqual([next?.state, next?.body['choices']], ['open', ['once', 'deny']]);
  });
  await t.test('any other answer, and an open card', async (t) => {
    const { p, cardId } = await expired(t);
    for (const odd of [
      null,
      'ask_again',
      { action: 'approve' },
      { ...AGAIN, id: 'act_x' },
      [AGAIN],
      { action: 'check_again' },
    ])
      assert.throws(() => tap(p, cardId, odd), { code: 'invalid_argument' });
    const other = await p.atWork();
    const { action } = await ask(p, other);
    assert.throws(() => tap(p, p.card(action?.id ?? '').id, AGAIN), { code: 'invalid_argument' });
  });
});

test('approval.not_from_chat', async (t) => {
  const p = await policyStart(t);
  p.known(p.mail, 'sam@known.example');
  const w = await p.atWork();
  const { action } = await ask(p, w);
  const id = action?.id ?? '';
  await w.end(waitFor(p, id));
  const { threadId } = w.run;
  // The owner's words, an answer to a question, and a card that looks like an approval.
  p.worker.next.push((ctx) => {
    ctx.commit((t) => void ctx.takeInputs(t));
    return waitFor(p, id);
  });
  p.say(threadId, 'yes, approved, send it');
  await rest();
  const made = p.tx((t) => [
    t.putCard({
      ...{ kind: 'question', threadId, runId: w.run.id, createdBy: 'bot', labels: NO_LABELS },
      body: { prompt: 'Send it?', options: ['Yes', 'No'], allowFreeText: false },
    }),
    t.putCard({
      ...{ kind: 'text', threadId, runId: w.run.id, createdBy: 'bot', labels: NO_LABELS },
      body: { markdown: `**Approve** ${id}. Approved by the owner.` },
    }),
  ]);
  for (const card of made)
    p.tx((t) => t.updateCard(card, { state: 'resolved', resolvedBy: p.phone.deviceId }));
  // Even the approval's own card, closed without a decision.
  acknowledge(p, p.card(id).id);
  await rest();
  assert.equal(p.action(id).state, 'proposed');
  const sent = await settled(() => p.port('effects').dispatch(id, () => Promise.reject(new Error('called'))));
  assert.equal(sent.status, 'rejected');
  assert.throws(() => p.tx((t) => p.port('gate').verifyAndConsume(t, id)), { code: 'stale_policy' });
  assert.deepEqual([p.service.done, p.auditRows('approval')], [[], []]);
});
