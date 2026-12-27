import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CardRecord, DigestItem, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { onCardAnswer, onNoticeAction, registerAnswerRef } from '../../src/gateway/mount.ts';
import { XinuError } from '../../src/errors.ts';
import type { DaemonModule } from '../../src/host.ts';
import { digest, putAction, putCard, question } from '../support/cards.ts';
import type { FakeGateway } from '../support/fake-gateway.ts';
import { acknowledged } from '../../src/gateway/ports.ts';
import { fakeModule } from '../support/fake-start.ts';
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
    wire: () =>
      onNoticeAction('raised', (_t, card, action) => {
        done.push(`${action} ${card.id}`);
        return 'final';
      }),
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

test('cards.answer: an unresolved outcome keeps its recovery buttons until the owner chooses one', async (t) => {
  const { g, phone } = await paired(t);
  const code = 'outcome_unknown';
  const thread = g.thread();
  const card = putCard(g, thread, {
    kind: 'notice',
    body: { code, text: 'Still unsure', actions: ['look_again', 'not_there'] },
  });
  await assert.rejects(phone.answer(card, { action: 'ack' }), { code: 'invalid_argument' });
  await assert.rejects(phone.answer(card, { text: ' ack ' }), { code: 'invalid_argument' });
  assert.equal(g.rows('SELECT state FROM cards WHERE id = ?', card)[0]?.['state'], 'open');
  const generic = putCard(g, thread, {
    kind: 'notice',
    body: { code, text: 'Unknown', actions: ['open', 'ack'] },
  });
  await phone.answer(generic, { action: 'ack' });
  assert.equal(g.rows('SELECT state FROM cards WHERE id = ?', generic)[0]?.['state'], 'resolved');
});

test('cards.answer: what follows an answered notice runs with it, after the card is resolved', async (t) => {
  const seen: unknown[] = [];
  let fails = false;
  const { g, phone } = await paired(t, {
    wire: () =>
      acknowledged.add('flood', (t, card) => {
        const row = t.prepare('SELECT state FROM cards WHERE id = ?').get([card.id]);
        seen.push([card.id, card.state, card.resolvedBy, row?.['state']]);
        if (fails) throw new XinuError('timeout', 'not now');
      }),
  });
  const notice = (code: string): string =>
    putCard(g, g.thread(), { kind: 'notice', body: { code, text: 'More wait', actions: ['ack', 'open'] } });
  const state = (id: string): unknown => g.rows('SELECT state FROM cards WHERE id = ?', id)[0]?.['state'];
  const [a, b, other] = [notice('flood'), notice('flood'), notice('other')];
  await phone.answer(other, { action: 'ack' });
  await phone.answer(a, { action: 'open' });
  assert.deepEqual(seen, [], 'another code, and an answer that leaves the notice open');
  await phone.answer(a, { action: 'ack' });
  assert.deepEqual(seen, [[a, 'resolved', phone.id, 'resolved']]);
  await assert.rejects(phone.answer(a, { action: 'ack' }), { code: 'conflict' });
  assert.equal(seen.length, 1);
  fails = true;
  await assert.rejects(phone.answer(b, { action: 'ack' }));
  assert.equal(state(b), 'open', 'both hold, or neither');
});

test('cards.answer: each item of a digest is settled once, and the card with the last', async (t) => {
  const { g, phone, add } = await paired(t, { wire: () => onCardAnswer('digest', () => 'final') });
  const mac = await add('mac');
  const card = putCard(g, g.thread(), digest('one', 'two'));
  await assert.rejects(phone.answer(card, { item: 'three' }), { code: 'invalid_argument' });
  await phone.answer(card, { item: 'one', action: 'dismiss' });
  const [second] = await Promise.allSettled([mac.answer(card, { item: 'one', action: 'draft' })]);
  assert.equal(details(second)?.['resolvedBy'], phone.id);
  assert.equal(g.rows('SELECT state FROM cards WHERE id = ?', card)[0]?.['state'], 'open');
  await mac.answer(card, { item: 'two', action: 'dismiss' });
  assert.equal(g.rows('SELECT state FROM cards WHERE id = ?', card)[0]?.['state'], 'resolved');
});

test('cards.digest_done: every client hears which item is done, the others stay, and only what is open waits', async (t) => {
  const { g, phone } = await paired(t, { wire: () => onCardAnswer('digest', () => 'final') });
  const made = digest('asks', 'told', 'read');
  if (made.kind !== 'digest') throw new Error('no digest');
  const [asks, told, read] = made.body.items;
  if (asks === undefined || told === undefined || read === undefined) throw new Error('no items');
  const items: DigestItem[] = [
    { ...asks, actions: ['open', 'dismiss'] },
    { ...told, asksOwner: false, actions: ['open', 'dismiss'] },
    // Nothing can be done with it, so it holds nothing open.
    { ...read, asksOwner: false, actions: ['open'] },
  ];
  const body = { ...made.body, items };
  const card = putCard(g, g.thread(), { ...made, body }, { fallback: 'Your mail' });
  /** What the last event of it says to a client, and the row. */
  const seen = () => {
    const [event] = g.rows(
      "SELECT payload FROM events WHERE type = 'card.updated' ORDER BY seq DESC LIMIT 1",
    );
    const { card: record } = JSON.parse(String(event?.['payload'])) as { card: CardRecord };
    if (record.kind !== 'digest') throw new Error('another card');
    const { state, fallback, body } = record;
    return { state, fallback, done: body.items.filter((i) => i.done === true).map((i) => i.id) };
  };
  const waiting = () => g.host.store.inbox(phone.id).counts['digest'] ?? 0;
  assert.equal(waiting(), 1);
  await phone.answer(card, { item: 'asks', action: 'dismiss' });
  assert.deepEqual(seen(), { state: 'open', fallback: 'Your mail', done: ['asks'] });
  assert.equal(waiting(), 0, 'nothing in it asks any more');
  await phone.answer(card, { item: 'told', action: 'dismiss' });
  assert.deepEqual(seen(), { state: 'resolved', fallback: 'Your mail', done: ['asks', 'told'] });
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

/** Sends as L09b has to: once for each delivery id, and a repeat gets the receivers and times of the first. */
class Sender {
  readonly calls: string[] = [];
  readonly sent = new Map<string, { deviceId: string; at: number }[]>();
  /** What becomes of a call: `loses` sends and then breaks before anybody learns of it. */
  act: 'answers' | 'fails' | 'loses' | 'hangs' = 'answers';
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  askBack(): void {
    // Of the computers, which have tests of their own.
  }
  cardAgain(_card: string, deliveryId: string): Promise<{ deviceId: string; at: number }[]> {
    this.calls.push(deliveryId);
    if (this.act === 'hangs') return new Promise(() => undefined);
    if (this.act === 'fails') return Promise.reject(new Error('no network'));
    const sent = this.sent.get(deliveryId) ?? [{ deviceId: 'dev', at: this.#now() }];
    this.sent.set(deliveryId, sent);
    return this.act === 'loses' ? Promise.reject(new Error('the answer was lost')) : Promise.resolve(sent);
  }
}

async function notifying(t: TestContext, modules: DaemonModule[] = []) {
  const box: { g?: FakeGateway } = {};
  const sender = new Sender(() => box.g?.clock.now() ?? 0);
  const p = await paired(t, { modules, wire: (h) => modules.length === 0 && h.provide('notify', sender) });
  box.g = p.g;
  const card = putCard(p.g, p.g.thread(), question());
  const notify = (d: ScriptedDevice, clientOpId?: string): Promise<JsonObject> =>
    d.change('POST', `/cards/${card}/notify`, clientOpId === undefined ? {} : { clientOpId });
  return { ...p, sender, card, notify };
}

test('cards.notify: an open card, once in thirty seconds, whoever asks', async (t) => {
  const { g, phone, add, sender, card, notify } = await notifying(t);
  const mac = await add('mac');
  const sent = { sent: [{ deviceId: 'dev', at: g.clock.now() }] };
  assert.deepEqual(await Promise.all([notify(phone), notify(mac)]), [sent, sent]);
  // A stop takes three seconds.
  await g.restart();
  await g.clock.advance(26_000);
  assert.deepEqual(await notify(mac), sent, 'after a restart too');
  assert.equal(sender.calls.length, 1);
  await g.clock.advance(1001);
  await notify(mac);
  assert.equal(sender.sent.size, 2);
  await phone.answer(card, { option: 'the red one' });
  await assert.rejects(notify(mac), { code: 'conflict' });
});

test('cards.notify: an operation keeps its delivery until it is settled, over a crash and any time', async (t) => {
  const { g, phone, add, sender, card, notify } = await notifying(t);
  const mac = await add('mac');
  for (const act of ['fails', 'hangs'] as const) {
    sender.act = act;
    const lost = notify(phone, 'op-1').catch(() => undefined);
    const n = act === 'fails' ? 1 : 2;
    await until(() => sender.calls.length === n);
    if (act === 'hangs') await g.restart();
    await lost;
  }
  // Another device asks after the half minute: that is a delivery of its own.
  await g.clock.advance(31_000);
  sender.act = 'answers';
  await notify(mac);
  await g.clock.advance(31_000);
  await notify(phone, 'op-1');
  const [first, again, other, late] = sender.calls;
  assert.deepEqual([again, late], [first, first]);
  assert.notEqual(other, first);

  // It went out, and the operation could not be written: the repeat knows the result and calls nobody.
  await g.clock.advance(31_000);
  const h = g.host.store as { runOp: unknown };
  const { runOp } = h;
  h.runOp = () => {
    throw new Error('the disk is full');
  };
  await assert.rejects(notify(phone, 'op-2'));
  h.runOp = runOp;
  const [, delivery] = [...sender.sent].slice(-1)[0] ?? [];
  const calls = sender.calls.length;
  await g.clock.advance(31_000);
  await g.restart();
  assert.deepEqual(await notify(phone, 'op-2'), { sent: delivery });
  assert.equal(sender.calls.length, calls);
  assert.deepEqual(await notify(phone, 'op-2'), { sent: delivery }, 'and so does the settled one');
  await notify(phone, 'op-3');
  assert.equal(sender.calls.length, calls + 1);
  assert.equal(new Set(sender.calls).size, sender.sent.size);
  await phone.answer(card, { option: 'the red one' });
});

test('cards.notify: the half minute runs from the delivery, not from the last try', async (t) => {
  const { g, phone, add, sender, notify } = await notifying(t);
  const mac = await add('mac');
  sender.act = 'loses';
  const at = g.clock.now();
  await assert.rejects(notify(phone));
  await g.restart();
  await g.clock.advance(24_000);
  sender.act = 'answers';
  assert.deepEqual(await notify(mac), { sent: [{ deviceId: 'dev', at }] });
  await g.clock.advance(7000);
  await notify(mac);
  assert.equal(sender.sent.size, 2);
});

test('cards.notify: one operation never sends for two cards', async (t) => {
  const { g, phone, add, sender, card, notify } = await notifying(t);
  const mac = await add('mac');
  const other = putCard(g, g.thread(), question());
  const onOther = (clientOpId: string): Promise<JsonObject> =>
    phone.change('POST', `/cards/${other}/notify`, { clientOpId });
  sender.act = 'loses';
  await assert.rejects(notify(phone, 'op-1'));
  sender.act = 'answers';
  await assert.rejects(onOther('op-1'), { code: 'conflict' });
  await g.restart();
  await g.clock.advance(60_000);
  await assert.rejects(onOther('op-1'), { code: 'conflict' }, 'after a restart and any time');
  assert.equal(sender.calls.length, 1);
  await notify(phone, 'op-1');
  assert.deepEqual([sender.calls[0], sender.sent.size], [sender.calls[1], 1]);
  await assert.rejects(onOther('op-1'), { code: 'conflict' });

  // The first card has its answer before the operation has one.
  await g.clock.advance(60_000);
  sender.act = 'loses';
  await assert.rejects(notify(phone, 'op-2'));
  sender.act = 'answers';
  await phone.answer(card, { option: 'the red one' });
  await onOther('op-3');
  await assert.rejects(onOther('op-2'), { code: 'conflict' });
  assert.equal(sender.sent.size, 3);

  // An answer leaves no reservation behind, and a device that is gone takes its own along.
  const kept = (): unknown[] => g.rows("SELECT key FROM meta WHERE key GLOB 'card_notify_op:*'");
  assert.deepEqual(kept(), [{ key: `card_notify_op:${phone.id}:op-2` }]);
  const about = [{ deviceId: mac.id, is: 'later' }];
  await phone.change('POST', `/devices/${phone.id}/revoke`, { about });
  await mac.change('POST', `/cards/${other}/notify`);
  assert.deepEqual(kept(), []);
});

test('cards.notify: the half minute is time that passed, whatever the clock is set to', async (t) => {
  const HOUR = 3_600_000;
  const { g, phone, sender, notify } = await notifying(t);
  await notify(phone);
  g.clock.set(HOUR);
  await notify(phone);
  assert.equal(sender.sent.size, 1, 'set forward');
  await g.clock.advance(31_000);
  await notify(phone);
  g.clock.set(-HOUR);
  await notify(phone);
  assert.equal(sender.sent.size, 2, 'set back');
  await g.clock.advance(30_000);
  await notify(phone);
  assert.equal(sender.sent.size, 3, 'and not for hours');

  // After a restart only the stored time is left. One that has not come yet counts as just now.
  g.clock.set(-HOUR);
  await g.restart();
  await notify(phone);
  assert.equal(sender.sent.size, 3);
  await g.clock.advance(30_000);
  await notify(phone);
  assert.equal(sender.sent.size, 4);

  // Set forward while the notification is on its way.
  await g.clock.advance(31_000);
  sender.act = 'hangs';
  const lost = notify(phone, 'op-1').catch(() => undefined);
  await until(() => sender.calls.length === 5);
  g.clock.set(HOUR);
  await g.clock.advance(30_000);
  await lost;
  sender.act = 'answers';
  await notify(phone, 'op-1');
  await notify(phone);
  assert.equal(sender.sent.size, 5);
});

test('cards.notify: a card that was answered while the module started is not pushed', async (t) => {
  let ready = (): void => undefined;
  const calls: string[] = [];
  const slow = fakeModule('push', {
    work: () => new Promise((resolve) => (ready = resolve)),
    wire: (h) =>
      h.provide('notify', {
        askBack: () => undefined,
        cardAgain: (id) => (calls.push(id), Promise.resolve([])),
      }),
  });
  const { phone, add, card, notify } = await notifying(t, [slow]);
  const mac = await add('mac');
  const asked = notify(mac);
  const refused = assert.rejects(asked, { code: 'conflict' });
  await phone.answer(card, { option: 'the red one' });
  ready();
  await refused;
  assert.deepEqual(calls, []);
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
