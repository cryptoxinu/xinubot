import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sentPage } from '../../src/errands/sent.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import { MATCHES_FOR } from '../../src/outbound/handoff.ts';
import { MAY_HAVE_GONE, endDrafts } from '../../src/voices/restored.ts';
import type { Draft } from '../../src/voices/types.ts';
import {
  type OutboundTest,
  NORA,
  OTHER,
  accountId,
  codeOf,
  errorOf,
  outboundStart,
} from '../support/outbound-start.ts';
import { DEVICE } from '../support/temp-store.ts';

const WEEK = 7 * 24 * 60 * 60_000;
const TEXTS = accountId('apple_messages', 'work');
const rowOf = (x: OutboundTest, id: string): string =>
  String(x.store.readTx((r) => r.prepare('SELECT state FROM handoffs WHERE id = ?').get([id]))?.['state']);
const events = (x: OutboundTest): number => x.count('SELECT count(*) AS n FROM style_events');
const reports = (x: OutboundTest): { level: string; deviceId?: string; messageId?: string }[] =>
  x.store.readTx((r) =>
    r
      .prepare("SELECT body FROM audit_log WHERE kind = 'send.reported' ORDER BY rowid")
      .all()
      .map((a) => JSON.parse(String(a['body'])) as { level: string }),
  );
const seen = (x: OutboundTest, id: string, messageId: string, after = 60_000): boolean => {
  const { at = 0 } =
    x
      .port('handoffs')
      .open(TEXTS)
      .find((h) => h.id === id) ?? {};
  return x.tx((tx) => x.port('handoffs').seenInStore(tx, id, { messageId, at: at + after }));
};

test('handoff.exclusive: while the owner has it in Messages nobody else changes or sends it, after a restart too', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const p = await x.prepare(d);
  const id = await x.handOff(d);
  assert.deepEqual(x.states(d, p.actionId), ['handed_off', 'superseded', 'open']);
  assert.throws(() => x.sign(p), 'the signature of before sends nothing');
  const { participants, text } = x.words(id);
  assert.deepEqual([participants, text], [[NORA], x.shown(d)]);
  assert.throws(() => x.words(id, OTHER), 'another device has no Messages of this hand-off open');
  for (const isAfter of [false, true]) {
    if (isAfter) await x.crash();
    const { rev } = x.now(d);
    for (const answer of [
      { action: 'edit', rev, text: 'Other words.' },
      { action: 'discard', rev },
      { action: 'handoff', rev },
    ]) {
      const e = await errorOf(x.tap(d, answer, OTHER));
      assert.equal(e.code, 'conflict', answer.action);
      const { handoff } = e.details as { handoff?: { id: string; deviceId: string } };
      assert.deepEqual([handoff?.id, handoff?.deviceId], [id, DEVICE], answer.action);
    }
    assert.equal(await codeOf(x.prepare(d, { device: OTHER })), 'conflict');
    assert.equal(await codeOf(x.tap(d, { action: 'reported_sent', handoffId: 'another' })), 'conflict');
    assert.deepEqual([x.now(d).state, rowOf(x, id), x.settling().length], ['handed_off', 'open', 0]);
  }
  // "Not sent": the draft is there again, and the hand-off is over for good.
  await x.tap(d, { action: 'not_sent', handoffId: id });
  assert.deepEqual([...x.states(d), rowOf(x, id)], ['open', null, 'open', 'not_sent']);
  assert.throws(() => x.words(id));
  assert.equal(await codeOf(x.tap(d, { action: 'reported_sent', handoffId: id })), 'conflict');
  const again = await x.handOff(d);
  assert.notEqual(again, id);
  assert.equal(await codeOf(x.tap(d, { action: 'not_sent', handoffId: id })), 'conflict');
  assert.deepEqual([rowOf(x, again), events(x), reports(x)], ['open', 0, []]);
  assert.throws(() => x.words(id), 'and the words of the second are not given for the first');
  assert.deepEqual(x.service.texts(), []);
});

test('handoff.approved: a stale tap cannot replace an approved send', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const p = await x.prepare(d);
  x.sign(p);
  assert.equal(await codeOf(x.tap(d, { action: 'handoff', rev: x.now(d).rev }, OTHER)), 'conflict');
  assert.deepEqual(x.states(d), ['prepared', 'approved', 'open']);
  await x.tap(d, { action: 'undo', actionId: p.actionId });
  assert.deepEqual(x.service.texts(), []);
});

test('handoff.hidden: words kept off the card do not go to Messages either', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const key = ['sk', 'ant', 'api03', 'x'.repeat(80)].join('-');
  await x.tap(d, { action: 'edit', rev: d.rev, text: `The key is ${key}` });
  assert.equal(x.card(d).body.text.includes(key), false);
  assert.equal(await codeOf(x.tap(d, { action: 'handoff', rev: x.now(d).rev })), 'policy_blocked');
  assert.deepEqual(x.port('handoffs').open(TEXTS), []);
  assert.deepEqual(x.states(d), ['open', null, 'open']);
  await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: 'See you at the café.' });
  assert.equal(x.words(await x.handOff(d))['text'], 'See you at the café.');
});

test('handoff.identity: a different card text cannot start or supply a hand-off', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const change = (text: string): void => {
    const { body } = x.card(d);
    x.tx((tx) => tx.updateCard(d.cardId, { body: { ...body, text } }));
  };
  change('Other words.');
  assert.equal(await codeOf(x.handOff(d)), 'policy_blocked');
  change(x.shown(d));
  const id = await x.handOff(d);
  change('Other words.');
  assert.throws(() => x.words(id), { code: 'policy_blocked' });
  assert.deepEqual(x.port('handoffs').open(TEXTS), []);
});

test('handoff.reported: "I sent it" counts as a send of the owner, with no action behind it', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const id = await x.handOff(d);
  await x.tap(d, { action: 'reported_sent', handoffId: id }, OTHER);
  assert.deepEqual([...x.states(d), rowOf(x, id)], ['sent', null, 'resolved', 'reported']);
  assert.deepEqual([x.known(d, NORA), events(x)], [true, 1]);
  assert.deepEqual(
    reports(x).map((r) => [r.level, r.deviceId, r.messageId]),
    [['submitted', OTHER, undefined]],
  );
  assert.equal(x.count('SELECT count(*) AS n FROM actions'), 0);
  assert.equal(x.card(d).body.handoff?.state, 'reported');
});

test('handoff.seen: the message in the store of Messages ends one hand-off, within its ten minutes', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const id = await x.handOff(d);
  assert.deepEqual(
    x
      .port('handoffs')
      .open(TEXTS)
      .map((h) => [h.id, h.chat, h.text]),
    [[id, NORA, x.shown(d)]],
  );
  assert.deepEqual(x.port('handoffs').open(accountId('apple_messages', 'personal')), []);
  assert.equal(seen(x, id, 'guid-0', -1), false, 'older than the hand-off');
  assert.equal(seen(x, id, 'guid-0', MATCHES_FOR + 1), false, 'too late');
  assert.equal(rowOf(x, id), 'open');
  assert.equal(seen(x, id, 'guid-1'), true);
  assert.deepEqual([...x.states(d), rowOf(x, id)], ['sent', null, 'resolved', 'seen']);
  assert.deepEqual(
    reports(x).map((r) => [r.level, r.messageId]),
    [['read_back', 'guid-1']],
  );
  assert.equal(seen(x, id, 'guid-2'), false, 'it is over');

  const other = await x.text({ recipients: [{ handle: '+12125550102' }] });
  const second = await x.handOff(other);
  assert.equal(seen(x, second, 'guid-1'), false, 'that message has ended another one');
  assert.equal(x.now(other).state, 'handed_off');
});

test('handoff.only_messages: a mail is not opened there, and one that has been changed since neither', async (t) => {
  const x = await outboundStart(t);
  const m = await x.mail();
  assert.equal(await codeOf(x.tap(m, { action: 'handoff', rev: 1 })), 'unsupported');
  const d = await x.text();
  await x.tap(d, { action: 'edit', rev: 1, text: 'Later tonight.' });
  assert.equal(await codeOf(x.tap(d, { action: 'handoff', rev: 1 })), 'conflict');
  assert.equal(x.words(await x.handOff(d))['text'], 'Later tonight.');
});

async function lost(x: OutboundTest): Promise<{ d: Draft; id: string; card: string }> {
  const d = await x.text();
  const id = await x.handOff(d);
  await x.away(WEEK + 80 * 60_000);
  const [card] = x.settling();
  assert.deepEqual([x.now(d).state, rowOf(x, id)], ['expired', 'unknown']);
  assert.deepEqual(card?.body.settles, { handoffId: id });
  return { d, id, card: card?.id ?? '' };
}

test('handoff.settled: the question keeps what the owner said about that copy', async (t) => {
  for (const action of ['not_sent', 'reported_sent']) {
    const x = await outboundStart(t);
    const { d, id, card } = await lost(x);
    const before = x.settling()[0]?.body.handoff;
    await x.answerOn(card, { action, handoffId: id }, OTHER);
    const resolved = x.store.readTx((r) => visibleCard(r, card, DEVICE));
    assert.ok(resolved.kind === 'draft');
    assert.deepEqual([resolved.state, resolved.resolvedBy], ['resolved', OTHER]);
    const state = action === 'not_sent' ? 'not_sent' : 'reported';
    assert.deepEqual(resolved.body.handoff, { ...before, state });
    assert.deepEqual(resolved.body.settles, { handoffId: id });
    assert.equal(rowOf(x, id), state);
    assert.equal(x.now(d).state, action === 'not_sent' ? 'expired' : 'sent');
    const levels = reports(x).map((r) => r.level);
    assert.deepEqual(levels, action === 'not_sent' ? [] : ['submitted']);
  }
});

test('handoff.unknown: nothing is assumed when its time is over, and a card of its own takes one answer', async (t) => {
  const x = await outboundStart(t);
  const { d, id, card } = await lost(x);
  assert.equal(events(x), 0, 'nobody has put it away');
  assert.equal(x.settling()[0]?.body.text, x.shown(d));
  await x.crash();
  await x.crash();
  assert.deepEqual(
    x.settling().map((c) => c.id),
    [card],
    'one, and not one more at each start',
  );
  assert.equal(await codeOf(x.answerOn(card, { action: 'edit', rev: 1, text: 'x' })), 'conflict');
  await x.answerOn(card, { action: 'reported_sent', handoffId: id });
  assert.deepEqual([...x.states(d), rowOf(x, id)], ['sent', null, 'resolved', 'reported']);
  assert.deepEqual([x.known(d, NORA), events(x), x.settling().length], [true, 1, 0]);
  assert.equal(await codeOf(x.answerOn(card, { action: 'not_sent', handoffId: id })), 'conflict');
});

test('handoff.unknown: an answer of before never closes words that were written since', async (t) => {
  const x = await outboundStart(t);
  const { d, id, card } = await lost(x);
  const original = x.shown(d);
  await x.tap(d, { action: 'reopen' });
  await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: 'Something else by now.' });
  const before = events(x);
  await x.answerOn(card, { action: 'reported_sent', handoffId: id });
  assert.deepEqual([x.now(d).state, rowOf(x, id)], ['open', 'reported']);
  assert.deepEqual([x.card(d).body.text, x.known(d, NORA)], ['Something else by now.', false]);
  assert.deepEqual([events(x) - before, reports(x).length], [0, 1]);
  const old = x.tx((tx) => sentPage(tx, {}, DEVICE, 0)).sent?.find((item) => item.id === id);
  assert.equal(old?.cardId, card);
  assert.equal(old?.what, original);
  assert.equal(old?.recipient, NORA);
});

test('handoff.purged: the words are gone, and the question stays without a name', async (t) => {
  for (const isLost of [false, true]) {
    const x = await outboundStart(t);
    const d = await x.text();
    const id = await x.handOff(d);
    if (isLost) await x.away(WEEK + 80 * 60_000);
    x.tx((tx) => x.port('drafts').purge(tx, d.id, 'tmb_1'));
    assert.throws(() => x.words(id));
    for (const isAfter of [false, true]) {
      if (isAfter) await x.crash();
      const cards = x.settling();
      assert.equal(cards.length, 1);
      const said = JSON.stringify(cards[0]);
      assert.ok(!said.includes(NORA) && !said.includes(x.shown(d)), said);
      assert.match(cards[0]?.fallback ?? '', /^A message you have since deleted may have gone/);
      assert.deepEqual([cards[0]?.body.text, cards[0]?.body.recipients], ['', []]);
    }
    const card = x.settling()[0]?.id ?? '';
    await x.answerOn(card, { action: 'reported_sent', handoffId: id });
    const resolved = x.store.readTx((r) => visibleCard(r, card, DEVICE));
    assert.ok(resolved.kind === 'draft');
    assert.equal(resolved.body.handoff?.state, 'reported');
    assert.deepEqual([resolved.body.text, resolved.body.recipients, resolved.fallback], ['', [], undefined]);
    assert.deepEqual([rowOf(x, id), x.settling().length, events(x)], ['reported', 0, 0]);
  }
});

test('handoff.restored: cancelling the new copy cannot settle the one from before a restore', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  x.tx((tx) => {
    endDrafts(tx);
    tx.updateCard(d.cardId, { state: 'expired' });
  });
  await x.tap(d, { action: 'reopen' });
  const tap = { action: 'handoff', rev: x.now(d).rev };
  assert.equal(await codeOf(x.tap(d, tap)), 'duplicate_unresolved');
  const id = await x.handOff(d, { despite: [d.id] });
  assert.equal(x.card(d).body.mayHaveGone, MAY_HAVE_GONE);
  await x.tap(d, { action: 'not_sent', handoffId: id });
  assert.equal(x.card(d).body.mayHaveGone, MAY_HAVE_GONE);
  assert.equal(await codeOf(x.tap(d, tap)), 'duplicate_unresolved');
  assert.deepEqual(x.service.texts(), []);
});

test('handoff.earlier_copy: a text that may have gone by hand stops a second one, until the owner names it', async (t) => {
  const x = await outboundStart(t);
  const { d, id } = await lost(x);
  await x.tap(d, { action: 'reopen' });
  // Another bot has the same to say, and the owner looks at both.
  const second = await x.text();
  for (const one of [d, second]) {
    const p = await x.prepare(one, { text: x.shown(d) });
    assert.deepEqual(
      p.earlier.map((e) => e.id),
      [id],
    );
    assert.equal(p.floor, true);
    assert.throws(() => x.sign(p), 'without the name of the copy');
  }
  const e = await errorOf(x.tap(second, { action: 'handoff', rev: x.now(second).rev }));
  assert.equal(e.code, 'duplicate_unresolved');
  const { earlier } = e.details as { earlier: { id: string }[] };
  const stale = { action: 'handoff', rev: x.now(second).rev, despite: [id, 'old-copy'] };
  assert.equal(await codeOf(x.tap(second, stale)), 'duplicate_unresolved');
  await x.handOff(second, { despite: earlier.map((c) => c.id) });
  assert.equal(x.now(second).state, 'handed_off');
  assert.deepEqual(x.service.texts(), []);
});

test('handoff.earlier_copy: after a hand-off that went the same text is asked about, with its time', async (t) => {
  for (const how of ['reported', 'seen'] as const) {
    const x = await outboundStart(t);
    const d = await x.text();
    const id = await x.handOff(d);
    if (how === 'seen') assert.equal(seen(x, id, 'guid-1'), true);
    else await x.tap(d, { action: 'reported_sent', handoffId: id });
    x.tx((tx) => x.port('drafts').purge(tx, d.id, 'tmb_1'));
    await x.wait(60 * 60_000);
    const p = await x.prepare(await x.text());
    assert.deepEqual([p.floor, p.earlier.map((e) => e.id)], [true, [id]], how);
    assert.ok((p.earlier[0]?.at ?? 0) > 0);
  }
});
