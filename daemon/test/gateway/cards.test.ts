import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { onCardAnswer, onNoticeAction, registerAnswerRef } from '../../src/gateway/mount.ts';
import { XinuError } from '../../src/errors.ts';
import { digest, putAction, putCard, question } from '../support/cards.ts';
import { paired } from '../support/paired.ts';
import { sample } from '../support/routes.ts';
import { Refused, type ScriptedDevice, until } from '../support/scripted-client.ts';

const details = (r: PromiseSettledResult<unknown>): JsonObject | undefined =>
  r.status === 'rejected' && r.reason instanceof Refused
    ? (r.reason.answer.body['details'] as JsonObject | undefined)
    : undefined;

test("cards.answer: a question takes one of its options or the owner's own words, and tells the run", async (t) => {
  const { g, phone, add } = await paired(t);
  const cli = await add('cli');
  const thread = g.thread();
  const card = putCard(g, thread, question());
  for (const wrong of [
    null,
    'the red one',
    { option: 'the green one' },
    { text: ' ' },
    { text: 'a', option: 'b' },
  ]) {
    await assert.rejects(cli.answer(card, wrong), { code: 'invalid_argument' });
  }
  assert.deepEqual(await cli.answer(card, { option: 'the red one' }), { cardId: card });
  assert.equal(g.engine.told.at(-1), `notify ${thread}`);
  const [row] = g.rows('SELECT state, body, resolved_by FROM cards WHERE id = ?', card);
  assert.equal((JSON.parse(String(row?.['body'])) as JsonObject)['answer'], 'the red one');
  assert.equal(row?.['resolved_by'], cli.id);
  const strict = putCard(g, thread, { kind: 'question', body: { prompt: 'Now?', allowFreeText: false } });
  await assert.rejects(phone.answer(strict, { text: 'yes' }), { code: 'invalid_argument' });
});

test('cards.answer: a notice is acknowledged, or does what its button says', async (t) => {
  const done: string[] = [];
  const { g, phone } = await paired(t, {
    wire: () => onNoticeAction('raised', (_t, card, action) => done.push(`${action} ${card.id}`)),
  });
  const notice = (code: string, ...actions: ('undo' | 'raise' | 'open' | 'keep')[]): string =>
    putCard(g, g.thread(), { kind: 'notice', body: { code, text: 'The day is at its limit', actions } });
  const a = notice('raised', 'raise', 'open');
  await assert.rejects(phone.answer(a, { action: 'undo' }), { code: 'invalid_argument' });
  await phone.answer(a, { action: 'open' });
  const state = (id: string): unknown => g.rows('SELECT state FROM cards WHERE id = ?', id)[0]?.['state'];
  assert.equal(state(a), 'open');
  await phone.answer(a, { action: 'raise' });
  assert.equal(state(a), 'resolved');
  assert.deepEqual(done, [`raise ${a}`]);
  const b = notice('other', 'undo');
  await assert.rejects(phone.answer(b, { action: 'undo' }), { code: 'unsupported' });
  await phone.answer(b, { action: 'ack' });
  assert.equal(state(b), 'resolved');
});

test('cards.answer: each item of a digest is settled once, and the card with the last', async (t) => {
  const { g, phone, add } = await paired(t, { wire: () => onCardAnswer('digest', () => 'final') });
  const mac = await add('mac');
  const card = putCard(g, g.thread(), digest('one', 'two'));
  await assert.rejects(phone.answer(card, { item: 'three' }), { code: 'invalid_argument' });
  await phone.answer(card, { item: 'one', action: 'dismiss' });
  const [second] = await Promise.allSettled([mac.answer(card, { item: 'one', action: 'draft' })]);
  assert.equal(details(second)?.['resolvedBy'], phone.id);
  assert.equal(g.rows('SELECT state FROM cards')[0]?.['state'], 'open');
  await mac.answer(card, { item: 'two', action: 'dismiss' });
  assert.equal(g.rows('SELECT state FROM cards')[0]?.['state'], 'resolved');
});

test('cards.answer: one that hands content back keeps the reference alone', async (t) => {
  const canary = 'the-text-to-paste';
  let gone = false;
  const { g, phone } = await paired(t, {
    wire: () => {
      onCardAnswer('draft', () => ({ stays: { ref: 'handoff', id: 'hnd_1' } }));
      registerAnswerRef('handoff', (_t, id) => {
        if (gone) throw new XinuError('not_found', 'the hand-off has ended');
        return { id, text: canary };
      });
    },
  });
  const card = putCard(g, g.thread(), { kind: 'draft', body: sample('DraftCard') });
  const first = await phone.answer(card, { action: 'handoff' }, 'op-handoff');
  assert.deepEqual(first, { id: 'hnd_1', text: canary });
  assert.deepEqual(await phone.answer(card, { action: 'handoff' }, 'op-handoff'), first);
  await g.restart();
  assert.deepEqual(await phone.answer(card, { action: 'handoff' }, 'op-handoff'), first);
  assert.ok(!JSON.stringify(g.rows('SELECT response FROM client_ops')).includes(canary));
  gone = true;
  await assert.rejects(phone.answer(card, { action: 'handoff' }, 'op-handoff'), { code: 'not_found' });
});

test('cards.answer: an expired card takes its one late answer and no other', async (t) => {
  let answered = 0;
  const { g, phone } = await paired(t, {
    wire: () => onCardAnswer('approval', () => (answered++, 'final')),
  });
  const card = putCard(g, g.thread(), { kind: 'approval', body: sample('ApprovalCard') });
  g.host.store.tx((tx) => tx.updateCard(card, { state: 'expired' }));
  await assert.rejects(phone.answer(card, { action: 'check_again' }), { code: 'conflict' });
  await phone.answer(card, { action: 'ask_again' });
  await assert.rejects(phone.answer(card, { action: 'ask_again' }), { code: 'conflict' });
  assert.equal(answered, 1);
});

test('cards.notify: an open card, once in thirty seconds, whoever asks', async (t) => {
  const calls: string[] = [];
  const { g, phone, add } = await paired(t, {
    wire: (h) =>
      h.provide('notify', {
        cardAgain: (id) => {
          calls.push(id);
          return Promise.resolve([{ deviceId: phone.id, at: 5 }]);
        },
      }),
  });
  const mac = await add('mac');
  const card = putCard(g, g.thread(), question());
  const notify = (d: ScriptedDevice): Promise<JsonObject> => d.change('POST', `/cards/${card}/notify`);
  const sent = { sent: [{ deviceId: phone.id, at: 5 }] };
  assert.deepEqual(await Promise.all([notify(phone), notify(mac)]), [sent, sent]);
  await g.clock.advance(29_000);
  assert.deepEqual(await notify(mac), sent);
  assert.equal(calls.length, 1);
  await g.clock.advance(1001);
  await notify(mac);
  assert.equal(calls.length, 2);
  await phone.answer(card, { option: 'the red one' });
  await assert.rejects(notify(mac), { code: 'conflict' });
});

test('cards.notify: one push for each half minute, over a restart, a failure and a crash', async (t) => {
  const calls: { cardId: string; deliveryId: string }[] = [];
  let act: 'answers' | 'fails' | 'hangs' = 'answers';
  const { g, phone, add } = await paired(t, {
    wire: (h) =>
      h.provide('notify', {
        cardAgain(cardId: string, deliveryId: string) {
          calls.push({ cardId, deliveryId });
          if (act === 'fails') return Promise.reject(new Error('no network'));
          if (act === 'hangs') return new Promise(() => undefined);
          return Promise.resolve([{ deviceId: 'dev', at: calls.length }]);
        },
      }),
  });
  const mac = await add('mac');
  const card = putCard(g, g.thread(), question());
  const notify = (d: ScriptedDevice, o: JsonObject = {}): Promise<JsonObject> =>
    d.change('POST', `/cards/${card}/notify`, o);
  const ids = (): string[] => calls.map((c) => c.deliveryId);
  const first = await notify(phone);
  await g.restart();
  assert.deepEqual(await notify(mac), first, 'another device, after a restart, within the time');
  assert.equal(calls.length, 1);

  await g.clock.advance(30_000);
  act = 'fails';
  await assert.rejects(notify(phone, { clientOpId: 'op-2' }));
  act = 'hangs';
  const lost = notify(phone, { clientOpId: 'op-2' }).catch(() => undefined);
  await until(() => calls.length === 3);
  await g.restart();
  await lost;
  act = 'answers';
  const third = await notify(phone, { clientOpId: 'op-2' });
  assert.deepEqual(await notify(mac), third);
  assert.equal(calls.length, 4);
  assert.match(ids()[1] ?? '', /./);
  assert.deepEqual(ids().slice(1), [ids()[1], ids()[1], ids()[1]], 'one delivery, whatever became of it');
  assert.notEqual(ids()[0], ids()[1]);
  // The time runs from the last try, so the next push is far enough from it.
  await g.clock.advance(29_000);
  await notify(phone);
  assert.equal(calls.length, 4);
  await g.clock.advance(1001);
  await notify(phone);
  assert.equal(new Set(ids()).size, 3);
});

test('cards.notify: unsupported until something sends notifications', async (t) => {
  const { g, phone } = await paired(t);
  const card = putCard(g, g.thread(), question());
  await assert.rejects(phone.change('POST', `/cards/${card}/notify`), { code: 'unsupported' });
});

test('two_devices.one_card: in one tick one answer is taken, and the other learns whose and when', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const thread = g.thread();
  const { runId } = await phone.send(thread, 'send it');
  await phone.connect();
  await mac.connect();
  const decide = (d: ScriptedDevice, actionId: string, decision: 'once' | 'deny'): Promise<JsonObject> => {
    if (decision === 'deny') return d.change('POST', `/actions/${actionId}/decision`, { decision });
    const body = canonicalJson({
      ...{ v: 1, kind: 'approval', actionId, digest: 'x', decision, epoch: 1, policyVersion: 1 },
      ...{ expiresAt: g.clock.now() + 1000, deviceId: d.id, nonce: d.nonce() },
    });
    const signature = d.approve?.sign(body) ?? '';
    const authority = { kind: 'approval', body, keyId: d.approve?.keyId ?? '', signature };
    return d.change('POST', `/actions/${actionId}/decision`, { decision, authority });
  };
  for (const [ours, theirs] of [
    ['once', 'once'],
    ['once', 'deny'],
  ] as const) {
    const { actionId, cardId } = putAction(g, thread, runId as string);
    const both = await Promise.allSettled([decide(phone, actionId, ours), decide(mac, actionId, theirs)]);
    const lost = both.findIndex((r) => r.status === 'rejected');
    assert.equal(both.filter((r) => r.status === 'rejected').length, 1, `${ours} and ${theirs}`);
    const winner = lost === 0 ? mac : phone;
    const loser = both[lost];
    assert.ok(loser !== undefined);
    const { resolvedBy, resolvedAt } = details(loser) ?? {};
    assert.deepEqual([resolvedBy, resolvedAt], [winner.id, g.clock.now()]);
    assert.equal(g.decisions.taken.filter((d) => d.actionId === actionId).length, 1);
    const seen = (d: ScriptedDevice): boolean =>
      d.applied().some((e) => {
        const { card } = e.payload as { card?: { id: string; resolvedBy?: string } };
        return card?.id === cardId && card.resolvedBy === winner.id;
      });
    await until(() => seen(phone) && seen(mac), 'the resolved card on both');
  }
  const card = putCard(g, thread, question());
  const answers = await Promise.allSettled([
    phone.answer(card, { option: 'the red one' }),
    mac.answer(card, { option: 'the blue one' }),
  ]);
  const lost = answers.find((r) => r.status === 'rejected');
  assert.ok(lost !== undefined && typeof details(lost)?.['resolvedAt'] === 'number');
});

test('cards.decision: what is signed must be what is asked', async (t) => {
  const { g, phone, add } = await paired(t);
  const cli = await add('cli');
  const thread = g.thread();
  const { runId } = await phone.send(thread, 'send it');
  const { actionId } = putAction(g, thread, runId as string);
  const send = (change: JsonObject, decision = 'once', more: JsonObject = {}): Promise<JsonObject> => {
    const body = canonicalJson({
      ...{ v: 1, kind: 'approval', actionId, digest: 'x', decision: 'once', epoch: 1, policyVersion: 1 },
      ...{ expiresAt: g.clock.now() + 1000, deviceId: phone.id, nonce: phone.nonce() },
      ...change,
    });
    const authority = { kind: 'approval', body, keyId: phone.approve?.keyId ?? '', signature: 'x' };
    return phone.change('POST', `/actions/${actionId}/decision`, { decision, authority, ...more });
  };
  await assert.rejects(phone.change('POST', `/actions/${actionId}/decision`, { decision: 'once' }), {
    code: 'needs_approval',
  });
  await assert.rejects(send({ actionId: 'act_other' }), { code: 'approval_mismatch' });
  await assert.rejects(send({}, 'always'), { code: 'approval_mismatch' });
  await assert.rejects(send({ deviceId: cli.id }), { code: 'approval_mismatch' });
  await assert.rejects(send({ epoch: 0 }), { code: 'stale_epoch' });
  await assert.rejects(send({ expiresAt: g.clock.now() }), { code: 'approval_expired' });
  const owner = phone.own({ kind: 'resume' });
  const wrong = { decision: 'once', authority: { kind: 'approval', ...owner } } as JsonObject;
  await assert.rejects(phone.change('POST', `/actions/${actionId}/decision`, wrong), {
    code: 'approval_mismatch',
  });
  assert.deepEqual(g.decisions.taken, []);
  assert.deepEqual(await send({}), { undoUntil: 1_800_000_010_000 });
  // A command line may say no.
  const next = putAction(g, thread, runId as string);
  assert.deepEqual(await cli.change('POST', `/actions/${next.actionId}/decision`, { decision: 'deny' }), {});
});

test('cards.timeline: an answered card is never told as open', async (t) => {
  const { g, phone } = await paired(t);
  const card = putCard(g, g.thread(), question());
  await phone.sync();
  await phone.answer(card, { option: 'the red one' });
  const { seq } = g.host.store.head();
  await phone.sync();
  const told = phone
    .applied()
    .filter((e) => e.type === 'card.updated')
    .map(
      (e) =>
        (e.payload as unknown as { card: { state: string; resolvedBy?: string; body: JsonObject } }).card,
    );
  assert.deepEqual(
    told.map((c) => [c.state, c.resolvedBy, c.body['answer']]),
    [['resolved', phone.id, 'the red one']],
  );
  assert.equal(phone.cursor, seq);
});

test('cards.answer: the words choose an option or a button, whatever the client knew of the card', async (t) => {
  const { g, phone } = await paired(t);
  const cli = phone;
  const thread = g.thread();
  const card = putCard(g, thread, {
    kind: 'question',
    body: { prompt: 'Now?', options: ['yes', 'no'], allowFreeText: false },
  });
  await assert.rejects(cli.answer(card, { text: 'perhaps' }), { code: 'invalid_argument' });
  await cli.answer(card, { text: ' yes\n' }, 'op-yes');
  await cli.answer(card, { text: ' yes\n' }, 'op-yes');
  const [row] = g.rows('SELECT body FROM cards WHERE id = ?', card);
  assert.equal((JSON.parse(String(row?.['body'])) as JsonObject)['answer'], 'yes');
  const notice = putCard(g, thread, {
    kind: 'notice',
    body: { code: 'x', text: 'The day is at its limit', actions: ['keep'] },
  });
  await assert.rejects(cli.answer(notice, { text: 'raise' }), { code: 'invalid_argument' });
  await cli.answer(notice, { text: 'keep' });
  assert.equal(g.rows('SELECT state FROM cards WHERE id = ?', notice)[0]?.['state'], 'resolved');
});
