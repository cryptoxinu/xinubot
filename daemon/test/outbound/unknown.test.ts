import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard, JsonObject, PrepareAnswer } from '@xinu/proto';
import { insertRow } from '../../src/connections/rows.ts';
import { epochChanged } from '../../src/engine/module.ts';
import { ownerZone } from '../../src/engine/zone.ts';
import type { StoredDrafts } from '../../src/voices/drafts.ts';
import { grantMaySend } from '../../src/voices/grant-may-send.ts';
import { MAY_HAVE_GONE, endDrafts } from '../../src/voices/restored.ts';
import { rest } from '../support/engine-start.ts';
import {
  MIRA,
  type OutboundTest,
  NORA,
  UNDO_MS,
  codeOf,
  errorOf,
  outboundStart,
} from '../support/outbound-start.ts';
import { crashAt } from '../support/race.ts';
import type { Draft } from '../../src/voices/types.ts';

const notices = (x: OutboundTest, code: string): number =>
  x.openCards('notice').filter((c) => c.body['code'] === code).length;
const KIM = 'kim@other.example';
const HOUR = 60 * 60_000;
/** The owner's answer on the notice, signed as the route takes it. */
const settle = (x: OutboundTest, actionId: string, to: 'confirmed' | 'failed'): void =>
  x.tx((tx) => x.port('actionStates').resolve(tx, actionId, to, 'owner'));
const signed = async (x: OutboundTest): Promise<{ d: Draft; p: PrepareAnswer }> => {
  const d = await x.text();
  const p = await x.prepare(d);
  x.sign(p);
  return { d, p };
};

// Where the daemon is killed, whether the service had it by then, and what the draft is after the start.
const KILLED: [point: string, went: number, after: string[]][] = [
  ['before_action_lease_commit', 0, ['prepared', 'approved', 'open']],
  ['before_dispatch_commit', 0, ['prepared', 'approved', 'open']],
  ['after_dispatch_commit', 0, ['sending', 'unconfirmed', 'open']],
  ['before_effect_call', 0, ['sending', 'unconfirmed', 'open']],
  ['after_effect_call', 1, ['sent', 'confirmed', 'resolved']],
  ['before_receipt_commit', 1, ['sent', 'confirmed', 'resolved']],
  ['after_receipt_commit', 1, ['sent', 'confirmed', 'resolved']],
];
for (const [point, went, after] of KILLED)
  test(`outbound.crash_points: killed at ${point}`, async (t) => {
    const x = await outboundStart(t);
    const { d, p } = await signed(x);
    await crashAt(point, () => x.wait(UNDO_MS), x.crash);
    await x.wait(60_000);
    assert.equal(x.service.done.length, went);
    assert.deepEqual(x.states(d, p.actionId), after);
    if (after[1] === 'approved') {
      // Nothing goes by itself after a start: the card offers "Send now".
      assert.deepEqual([x.card(d).body.held, x.card(d).body.undoUntil], [true, undefined]);
      await x.tap(d, { action: 'send_now', actionId: p.actionId });
      await rest();
      assert.deepEqual([x.service.texts(), x.states(d)[0]], [[x.shown(d)], 'sent']);
    } else if (after[1] === 'unconfirmed') {
      assert.deepEqual(x.card(d).body.settles, { actionId: p.actionId });
      assert.equal(notices(x, 'outcome_unknown'), 1);
      assert.equal(await codeOf(x.tap(d, { action: 'edit', rev: 1, text: 'other' })), 'conflict');
      assert.equal(await codeOf(x.prepare(d)), 'conflict');
      assert.equal(await codeOf(x.tap(d, { action: 'send_now', actionId: p.actionId })), 'conflict');
      settle(x, p.actionId, 'failed');
      assert.deepEqual(x.states(d), ['open', null, 'open']);
      assert.equal(x.card(d).body.notSent, undefined, 'the owner has said so themself');
      assert.equal(x.known(d, NORA), false);
      await x.send(d);
      assert.deepEqual([x.service.texts(), x.states(d)[0]], [[x.shown(d)], 'sent']);
    } else assert.ok(x.known(d, NORA));
    assert.equal(notices(x, 'outcome_unknown'), 0);
  });

test('outbound.crash_points: killed before the decision, and before prepare is stored', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const p = await x.prepare(d);
  await x.crash();
  assert.deepEqual(x.states(d), ['prepared', 'proposed', 'open']);
  x.sign(p);
  await x.wait(UNDO_MS);
  assert.equal(x.states(d)[0], 'sent');
  const late = await x.text({ brief: 'another thing' });
  // A draft that let go of its send: nobody can say yes to that one any more.
  const { actionId } = await x.prepare(late);
  x.tx((tx) => tx.prepare("UPDATE drafts SET action_id = NULL, state = 'open' WHERE id = ?").run([late.id]));
  await x.crash();
  assert.deepEqual(x.states(late, actionId), ['open', 'superseded', 'open']);
  await x.prepare(late);
  await x.wait(60 * 60_000 + 1);
  await rest();
  assert.deepEqual(x.states(late), ['open', null, 'open']);
  assert.equal(x.card(late).body.notSent, undefined, 'nobody had said yes to it');
});

test('outbound.unknown: the answer is lost, and only the key of this very send settles it', async (t) => {
  const x = await outboundStart(t);
  x.service.mode = 'lose';
  x.service.canLook = false;
  const { d, p } = await signed(x);
  await x.wait(UNDO_MS);
  await x.wait(5_000);
  await x.wait(30_000);
  assert.deepEqual(x.states(d), ['sending', 'unconfirmed', 'open']);
  const { state, actionId, settles } = x.card(d).body;
  // By these the app tells one that nobody knows of from an earlier copy, and offers to look again.
  assert.deepEqual([state, actionId, settles], ['sending', p.actionId, { actionId: p.actionId }]);
  assert.equal(notices(x, 'outcome_unknown'), 1);
  assert.equal(x.known(d, NORA), false, 'nobody knows that it went');

  // The same words sent by somebody else, whom the service does not name, are no proof (R-131).
  x.service.canLook = true;
  const [mine] = x.service.done.splice(0);
  x.service.done.push({ key: 'another', text: x.shown(d) });
  await x.tap(d, { action: 'check_again', actionId: p.actionId });
  await rest();
  assert.equal(x.states(d)[0], 'sending');
  x.service.done.push(mine ?? { key: '', text: '' });
  await x.tap(d, { action: 'check_again', actionId: p.actionId });
  await rest();
  assert.deepEqual(x.states(d), ['sent', 'confirmed', 'resolved']);
  assert.deepEqual([x.known(d, NORA), notices(x, 'outcome_unknown'), x.service.done.length], [true, 0, 2]);
});

test('outbound.earlier_copy: a second draft for them shows the copy that may have gone, and asks for it by name', async (t) => {
  const x = await outboundStart(t);
  x.service.mode = 'lose';
  x.service.canLook = false;
  const { d, p } = await signed(x);
  await x.wait(UNDO_MS);
  await x.wait(5_000);
  await x.wait(30_000);
  const second = await x.text();
  const q = await x.prepare(second);
  assert.deepEqual(
    q.earlier.map((e) => [e.id, e.state]),
    [[p.actionId, 'unconfirmed']],
  );
  assert.deepEqual(x.card(second).body.earlier, q.earlier);
  assert.ok(q.floor && q.choices.every((c) => c === 'once' || c === 'deny'));
  assert.throws(() => x.sign(q), 'without the name of the copy the signature is for something else');

  // "Check again": it did go, so the owner has written there today. The card says it anew, and still asks.
  x.service.canLook = true;
  await x.tap(second, { action: 'check_again' });
  await rest();
  assert.equal(x.states(d)[0], 'sent');
  assert.throws(() => x.sign(q, { despite: [p.actionId] }), { code: 'superseded' });
  assert.deepEqual(x.states(second, q.actionId), ['open', 'superseded', 'open']);
  x.service.mode = 'ok';
  const fresh = await x.prepare(second);
  assert.ok(fresh.flags.includes('you_replied'));
  const { earlier } = fresh;
  assert.deepEqual(x.card(second).body.earlier, earlier);
  assert.deepEqual(
    earlier.map((e) => [e.id, e.state]),
    [[p.actionId, 'confirmed']],
  );
  x.sign(fresh, { despite: earlier.map((e) => e.id) });
  await x.wait(UNDO_MS);
  assert.equal(x.states(second)[0], 'sent');
  assert.equal(x.service.done.length, 2);
});

test('outbound.earlier_copy: one that the owner says did not go is named no more, and needs no word of it', async (t) => {
  const x = await outboundStart(t);
  x.service.mode = 'lose';
  x.service.canLook = false;
  const { d, p } = await signed(x);
  await x.wait(UNDO_MS);
  await x.wait(5_000);
  await x.wait(30_000);
  const second = await x.text();
  const q = await x.prepare(second);
  assert.deepEqual(
    q.earlier.map((e) => e.id),
    [p.actionId],
  );
  // No look at a service proves that. The owner has seen that it is not there.
  x.service.done.length = 0;
  x.service.mode = 'ok';
  settle(x, p.actionId, 'failed');
  await x.tap(second, { action: 'check_again' });
  await rest();
  assert.deepEqual(x.states(d, p.actionId).slice(0, 2), ['open', 'failed']);
  assert.deepEqual(x.card(second).body.earlier, []);
  // The failed copy is an open draft again. The old sheet did not show that warning.
  assert.throws(() => x.sign(q), { code: 'superseded' });
  const fresh = await x.prepare(second);
  assert.deepEqual(fresh.earlier, []);
  assert.ok(fresh.flags.includes('other_draft'));
  x.sign(fresh);
  await x.wait(UNDO_MS);
  assert.deepEqual([x.states(second)[0], x.service.done.length], ['sent', 1]);
});

test('outbound.resolve: "It went" counts as a send, and "It did not go" gives the draft back', async (t) => {
  const x = await outboundStart(t);
  x.service.mode = 'lose';
  x.service.canLook = false;
  const { d, p } = await signed(x);
  await x.wait(UNDO_MS);
  settle(x, p.actionId, 'confirmed');
  assert.deepEqual(x.states(d), ['sent', 'confirmed', 'resolved']);
  assert.ok(x.known(d, NORA));
  assert.equal(x.service.done.length, 1);
});

test('outbound.not_applied: proof that nothing left opens the draft again and says so', async (t) => {
  const x = await outboundStart(t);
  x.service.mode = 'refuse';
  const { d, p } = await signed(x);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.states(d, p.actionId), ['open', 'failed', 'open']);
  assert.equal(x.card(d).body.notSent, 'It was not sent.');
  x.service.mode = 'ok';
  await x.prepare(d);
  assert.equal(x.card(d).body.notSent, undefined);
});

test('outbound.stopped_first: what is found just before the send stops it, and the card says why', async (t) => {
  const x = await outboundStart(t);
  // Every account here is a part of one suite. What the suite has met stands in the row of the suite alone.
  const suite = `acc_${'0'.repeat(25)}9`;
  const connection = { service: 'x', inForce: 1, since: 0, deadlines: [] };
  x.tx((tx) => {
    tx.prepare("UPDATE accounts SET config = json_set(config, '$.connection', json(?))").run([
      JSON.stringify({ ...connection, suite }),
    ]);
    insertRow(tx, x.clock, {
      ...{ id: suite, space: 'personal', kind: 'suite', label: 'Suite', state: 'ok' },
      ...{ connection, config: {} },
    });
  });
  const asks = (reason: string): void =>
    x.tx((tx) => {
      tx.prepare("UPDATE accounts SET state = 'needs_sign_in'").run();
      tx.prepare("UPDATE accounts SET config = json_set(config, '$.connection.reason', ?) WHERE id = ?").run([
        ...[reason, suite],
      ]);
    });
  const cases: [() => void, RegExp][] = [
    [() => void (x.channel.can = 'host_locked'), /The Mac was locked/],
    [() => asks('server_unreachable'), /did not answer in time/],
    [() => asks('expired'), /sign in again/],
  ];
  for (const [before, why] of cases) {
    const { d, p } = await signed(x);
    before();
    await x.wait(UNDO_MS);
    assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
    assert.match(x.card(d).body.notSent ?? '', why);
    x.channel.can = 'ok';
    x.tx((tx) => tx.prepare("UPDATE accounts SET state = 'ok'").run());
  }
  assert.deepEqual(x.service.texts(), []);
});

test('outbound.hook_fails: a draft that cannot be written down keeps its message at home, or is put right', async (t) => {
  const x = await outboundStart(t);
  const { d, p } = await signed(x);
  const drafts = x.port('drafts');
  const save = drafts.save.bind(drafts);
  const broken = (): never => {
    throw new Error('the draft cannot be written');
  };
  drafts.save = broken;
  await x.wait(UNDO_MS);
  assert.deepEqual([x.service.texts(), x.states(d, p.actionId)[1]], [[], 'approved']);

  // The receipt comes, and only then the draft cannot be written: it was sent, whatever its row says.
  drafts.save = save;
  await x.tap(d, { action: 'edit', rev: 1, text: 'Later tonight.' });
  let release = (): void => undefined;
  x.service.gate = new Promise((resolve) => (release = resolve));
  const q = await x.prepare(d);
  x.sign(q);
  await x.wait(UNDO_MS);
  assert.equal(x.states(d)[0], 'sending');
  drafts.save = broken;
  release();
  await rest();
  drafts.save = save;
  assert.deepEqual(x.states(d, q.actionId).slice(0, 2), ['sending', 'confirmed']);
  const e = await errorOf(x.tap(d, { action: 'edit', rev: 2, text: 'once more' }));
  const { state } = e.details as { state?: string };
  assert.deepEqual([e.code, state], ['conflict', 'sent'], 'the device hears that it went');
  assert.equal(await codeOf(x.prepare(d)), 'conflict');
  await x.crash();
  assert.deepEqual(x.states(d), ['sent', 'confirmed', 'resolved']);
  assert.deepEqual([x.known(d, NORA), x.service.done.length], [true, 1]);
});

/** One of which the draft could not be written down when it was given up to look for it. */
async function unwritten(x: OutboundTest, brief: string): Promise<{ d: Draft; p: PrepareAnswer }> {
  let release = (): void => undefined;
  x.service.gate = new Promise((resolve) => (release = resolve));
  const d = await x.text({ brief });
  const p = await x.prepare(d, { text: brief });
  x.sign(p, p.earlier.length === 0 ? {} : { despite: p.earlier.map((e) => e.id) });
  await x.wait(UNDO_MS);
  assert.equal(x.states(d)[0], 'sending');
  const drafts = x.port('drafts');
  const save = drafts.save.bind(drafts);
  drafts.save = () => {
    throw new Error('the draft cannot be written');
  };
  release();
  for (const ms of [0, 5_000, 30_000, 60_000]) await x.wait(ms);
  drafts.save = save;
  assert.deepEqual(x.states(d), ['sending', 'unconfirmed', 'open']);
  assert.equal(x.card(d).body.settles, undefined, 'the card does not know it');
  return { d, p };
}
test('outbound.repair: a card that missed that nobody knows asks for it after a start, also beside a broken one', async (t) => {
  const x = await outboundStart(t);
  x.service.mode = 'lose';
  x.service.canLook = false;
  const broken = await unwritten(x, 'late tonight');
  const { d, p } = await unwritten(x, 'late tomorrow');
  x.tx((tx) => tx.prepare("UPDATE drafts SET context = 'null' WHERE id = ?").run([broken.d.id]));
  await x.crash();
  const { body } = x.card(d);
  assert.deepEqual(
    [body.state, body.settles, body.actionId],
    ['sending', { actionId: p.actionId }, p.actionId],
  );
  assert.match(x.f.lines.join(''), new RegExp(`outbound\\.repair.*${broken.d.id}`));
});

test('outbound.nameless: a deleted message that may have gone gets one card without a word of it, until the owner knows', async (t) => {
  const x = await outboundStart(t);
  x.service.mode = 'lose';
  x.service.canLook = false;
  for (const [to, draft, says] of [
    ['failed', 'discarded', /did not go out/],
    ['confirmed', 'sent', /has gone out/],
  ] as const) {
    const { d, p } = await signed(x);
    await x.wait(UNDO_MS);
    for (const ms of [5_000, 30_000]) await x.wait(ms);
    const old = x.now(d).cardId;
    x.tx((tx) => {
      x.port('drafts').purge(tx, d.id, 'tmb_1');
      tx.updateCard(old, { state: 'superseded' });
    });
    const row = (): Record<string, unknown> =>
      x.store.readTx((r) =>
        r
          .prepare(
            `SELECT d.state, d.card_id AS card, c.state AS is_open, c.body FROM drafts d JOIN cards c ON c.id = d.card_id
             WHERE d.id = ?`,
          )
          .get([d.id]),
      ) ?? {};
    await x.crash();
    const first = row();
    assert.notEqual(first['card'], old);
    const body = JSON.parse(String(first['body'])) as DraftCard;
    assert.deepEqual(
      [first['state'], first['is_open'], body.settles, body.actionId],
      ['sending', 'open', { actionId: p.actionId }, undefined],
    );
    assert.match(body.text, /^A message you have since deleted may have gone, on \d+ \w+ \d{4}\./);
    assert.ok(!JSON.stringify(body).includes(NORA) && !JSON.stringify(body).includes(x.shown(d)));
    await x.crash();
    assert.equal(row()['card'], first['card'], 'and not one more at each start');
    settle(x, p.actionId, to);
    const last = row();
    assert.deepEqual([last['state'], last['is_open']], [draft, 'resolved']);
    const said = JSON.parse(String(last['body'])) as DraftCard;
    assert.deepEqual([said.state, said.settles], [draft, undefined]);
    assert.match(said.text, says);
  }
});

test('outbound.nameless_missed: an answer of the owner that could not be written down is on the card after a start', async (t) => {
  const x = await outboundStart(t);
  x.service.mode = 'lose';
  x.service.canLook = false;
  for (const [to, draft, says] of [
    ['failed', 'discarded', /did not go out/],
    ['confirmed', 'sent', /has gone out/],
  ] as const) {
    const { d, p } = await signed(x);
    await x.wait(UNDO_MS);
    for (const ms of [5_000, 30_000]) await x.wait(ms);
    const old = x.now(d).cardId;
    x.tx((tx) => {
      x.port('drafts').purge(tx, d.id, 'tmb_1');
      tx.updateCard(old, { state: 'superseded' });
      // It was made ready the day before it went.
      tx.prepare('UPDATE actions SET created_at = created_at - 86400000 WHERE id = ?').run([p.actionId]);
    });
    await x.crash();
    const row = (): Record<string, unknown> =>
      x.store.readTx((r) =>
        r
          .prepare(
            `SELECT d.state, a.state AS action, c.id, c.state AS card, c.body, a.dispatched_at AS went
             FROM drafts d JOIN cards c ON c.id = d.card_id JOIN actions a ON a.id = d.action_id WHERE d.id = ?`,
          )
          .get([d.id]),
      ) ?? {};
    const body = (): DraftCard => JSON.parse(String(row()['body'])) as DraftCard;
    const timeZone = x.store.readTx(ownerZone);
    const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone }).format(
      Number(row()['went']),
    );
    assert.ok(
      body().text.startsWith(`A message you have since deleted may have gone, on ${day}.`),
      body().text,
    );

    x.port('signals').reviewEnded = () => {
      throw new Error('it cannot be written');
    };
    settle(x, p.actionId, to);
    const missed = row();
    assert.deepEqual([missed['state'], missed['action'], missed['card']], ['sending', to, 'open']);
    await x.crash();
    const first = row();
    assert.deepEqual([first['id'], first['state'], first['card']], [missed['id'], draft, 'resolved']);
    assert.deepEqual([body().state, body().settles], [draft, undefined]);
    assert.match(body().text, says);
    await x.crash();
    assert.deepEqual(row(), first, 'and there is nothing left to do at the next start');
  }
});

test('outbound.restored: every draft that waited in the backup says that it may have gone, until it goes', async (t) => {
  const x = await outboundStart(t);
  const { d, p } = await signed(x);
  const idle = await x.text({ brief: 'another thing' });
  const q = await x.prepare(idle, { text: 'Another thing entirely.' });
  const thread = x.chat();
  const plain = await x.text({ brief: 'nobody has touched it' }, { thread });
  const late = await x.text({ brief: 'it had expired' });
  x.tx((tx) => {
    tx.prepare('UPDATE drafts SET edited_at = 1000 WHERE id = ?').run([late.id]);
    assert.equal((x.port('drafts') as unknown as StoredDrafts).expire(tx), 1);
  });
  // How a try from before went, on each of them.
  const tried = { notSent: 'It was not sent. An old word.', canSend: 'switched_off' };
  const context = `json_set(context, '$.notSent', '${tried.notSent}', '$.canSend', '${tried.canSend}')`;
  const shows = [idle, plain, late].map((one) => x.card(one));
  x.tx((tx) => {
    tx.prepare(`UPDATE drafts SET context = ${context}`).run();
    for (const { id, body } of shows)
      tx.updateCard(id, { body: { ...body, ...tried, grantMaySend: true } as DraftCard });
  });
  const all = [d, idle, plain, late];
  // As the transaction of a restore does it (L34).
  x.tx((tx) => {
    epochChanged(tx);
    endDrafts(tx);
    for (const { cardId } of [d, idle, plain]) tx.updateCard(cardId, { state: 'expired' });
  });
  assert.deepEqual(
    [d, idle].map((one, n) => x.states(one, [p, q][n]?.actionId ?? '')[1]),
    ['expired', 'expired'],
  );
  const says = (one: Draft): string | undefined => x.card(one).body.mayHaveGone;
  // Also the one that had expired by then, whose card the owner still has.
  for (const one of all) {
    const { body } = x.card(one);
    assert.deepEqual([body.state, body.rev], ['expired', x.now(one).rev]);
    assert.deepEqual([body.notSent, body.canSend], [undefined, undefined]);
    assert.deepEqual([body.held, body.undoUntil], [undefined, undefined]);
    assert.deepEqual([body.grantMaySend, body.noGrant], [false, 'may_have_gone']);
    assert.equal(body.mayHaveGone, MAY_HAVE_GONE);
  }

  // The owner opens each again and changes it, the bot writes one anew, and each says it still, also beside the next yes.
  for (const one of all) {
    const { notSent, canSend } = x.now(one).context;
    assert.deepEqual([notSent, canSend], [undefined, undefined]);
    const open = await x.tap(one, { action: 'reopen', rev: x.now(one).rev });
    assert.deepEqual([x.card(open).body.state, says(open)], ['open', MAY_HAVE_GONE]);
    assert.equal(grantMaySend({ ...open, lint: { ...open.lint, firstPass: true } }), 'may_have_gone');
  }
  const replaces = { draftId: plain.id, rev: x.now(plain).rev };
  const anew = await x.text({ brief: 'nobody has touched it yet', replaces }, { thread });
  assert.deepEqual([anew.id, says(anew)], [plain.id, MAY_HAVE_GONE]);
  const edited = await x.tap(late, { action: 'edit', rev: x.now(late).rev, text: 'Changed by hand.' });
  assert.equal(says(edited), MAY_HAVE_GONE);
  assert.equal((await x.prepare(edited)).mayHaveGone, MAY_HAVE_GONE);

  // It counts as an earlier copy of the same message, by the send that had a yes.
  const next = await x.prepare(x.now(d));
  assert.deepEqual(
    [next.mayHaveGone, next.earlier.map((e) => [e.id, e.state])],
    [MAY_HAVE_GONE, [[p.actionId, 'expired']]],
  );
  assert.throws(() => x.sign(next), 'it has to be named');
  // The other one had none in the older data. The owner can have given it since, so it counts by itself.
  const again = await x.prepare(x.now(idle));
  const ofIt = again.earlier.map((e) => [e.id, e.state]);
  assert.deepEqual(ofIt, [[idle.id, 'expired']]);
  const rules = again.rules as { ruleId: string }[];
  assert.ok(again.floor && rules.some((r) => r.ruleId === 'dup.unresolved'), JSON.stringify(rules));
  assert.ok(again.choices.every((c) => c === 'once' || c === 'deny') && again.grant === undefined);
  assert.throws(() => x.sign(again), 'it has to be named too');
  x.sign(next, { despite: [p.actionId] });
  // The service does not take it, and the card tells that try from the one that may have gone.
  x.service.mode = 'refuse';
  await x.wait(UNDO_MS);
  await rest();
  assert.equal(x.states(d)[0], 'open');
  assert.match(x.card(d).body.notSent ?? '', /^This time it was not sent\./);
  assert.equal(says(d), MAY_HAVE_GONE);
  x.service.mode = 'ok';
  await x.send(x.now(d));
  assert.deepEqual([x.states(d)[0], says(d)], ['sent', undefined], 'now it is known');
  await x.send(x.now(idle));
  assert.deepEqual([x.states(idle)[0], says(idle)], ['sent', undefined]);
});

test('outbound.restored: the same words to the same person in a new draft ask as well', async (t) => {
  const x = await outboundStart(t);
  const old = await x.text();
  x.tx((tx) => {
    epochChanged(tx);
    endDrafts(tx);
    tx.updateCard(old.cardId, { state: 'expired' });
  });
  const same = await x.text({ brief: 'the same once more' });
  const p = await x.prepare(same, { text: x.shown(old) });
  assert.deepEqual(
    p.earlier.map((e) => [e.id, e.state]),
    [[old.id, 'expired']],
  );
  assert.throws(() => x.sign(p), 'it has to be named');
  // Other words are another message.
  const other = await x.text({ brief: 'something else' });
  assert.deepEqual((await x.prepare(other, { text: 'Something else entirely.' })).earlier, []);
  const q = await x.prepare(x.now(same), { text: x.shown(old) });
  x.sign(q, { despite: [old.id] });
  await x.wait(UNDO_MS);
  assert.equal(x.states(same)[0], 'sent');
});

/** What a restore and a way back do to the drafts, and to their cards. */
const setBack = (x: OutboundTest): void =>
  x.tx((tx) => {
    epochChanged(tx);
    const open = tx.prepare("SELECT id FROM cards WHERE kind = 'draft' AND state = 'open'").all([]);
    endDrafts(tx);
    for (const { id } of open) tx.updateCard(String(id), { state: 'expired' });
  });
const dupRules = (p: PrepareAnswer): string[] =>
  (p.rules as { ruleId: string }[]).map((r) => r.ruleId).filter((r) => r.startsWith('dup.'));

test('outbound.was: what a draft was when older data brought it back asks for good, whatever is made of it since', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const words = x.shown(d);
  const { editedAt } = x.now(d);
  await x.wait(1000);
  setBack(x);

  /** The same words to the same person, in a chat that knows nothing of the first one. */
  let n = 0;
  const same = async (text = words, to: string = MIRA) => {
    const one = await x.mail({ brief: `once more ${(n += 1)}`, recipients: [{ handle: to }] });
    const p = await x.prepare(one, { text });
    await x.tap(one, { action: 'discard', rev: x.now(one).rev });
    return p;
  };
  const asks = async (what: string): Promise<void> => {
    const p = await same();
    assert.deepEqual(p.earlier, [{ id: d.id, state: 'expired', at: editedAt, to: MIRA }], what);
    assert.deepEqual(dupRules(p), ['dup.unresolved'], what);
  };
  await asks('as it was');
  const tap = (answer: JsonObject) => x.tap(d, { ...answer, rev: x.now(d).rev });
  await tap({ action: 'reopen' });
  await asks('opened again');
  await tap({ action: 'edit', text: 'Other words altogether.' });
  await asks('with other words');
  await tap({ action: 'signature', on: false });
  await asks('without its signature');
  const target = x.now(d).target as unknown as JsonObject;
  await tap({ action: 'edit', text: words, target: { ...target, to: [KIM] } });
  await asks('to somebody else');
  setBack(x);
  setBack(x);
  await asks('set back twice more');

  // What it has become is a second message, which can have gone as well.
  const bare = await x.mail({ brief: 'to Kim', recipients: [{ handle: KIM }] });
  await x.tap(bare, { action: 'signature', rev: 1, on: false });
  const toKim = await x.prepare(x.now(bare), { text: words });
  assert.deepEqual(
    toKim.earlier.map((e) => [e.id, e.to]),
    [[`${d.id}:1`, KIM]],
  );

  // The draft itself goes to Kim. It names what it was at both times, and the first message still asks.
  await tap({ action: 'reopen' });
  const p = await x.prepare(x.now(d));
  assert.deepEqual(p.earlier.map((e) => e.id).toSorted(), [d.id, `${d.id}:1`]);
  assert.deepEqual(dupRules(p).toSorted(), ['dup.other_target', 'dup.unresolved']);
  assert.throws(() => x.sign(p, { despite: [d.id] }), 'each of them has to be named');
  x.sign(p, { despite: p.earlier.map((e) => e.id) });
  await x.wait(UNDO_MS);
  assert.equal(x.states(d)[0], 'sent');
  await asks('and after it was sent as another message');

  // With its content the evidence goes, too.
  x.tx((tx) => x.port('drafts').purge(tx, d.id, 'tmb_1'));
  assert.deepEqual((await same()).earlier, []);
});

test('outbound.was: a day after it was sent as something else, what it was before still asks', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const words = x.shown(d);
  setBack(x);
  await x.tap(d, { action: 'reopen', rev: x.now(d).rev });
  const p = await x.send(x.now(d));
  assert.deepEqual([x.states(d)[0], p.earlier.map((e) => e.id)], ['sent', [d.id]]);
  const same = async (): Promise<[string[], string[]]> => {
    const one = await x.mail({ brief: 'once more' });
    const q = await x.prepare(one, { text: words });
    await x.tap(one, { action: 'discard', rev: x.now(one).rev });
    return [q.earlier.map((e) => e.id), dupRules(q)];
  };
  // It went just now, and that is the copy which is named.
  assert.deepEqual(await same(), [[p.actionId], ['dup.recent']]);
  // Later that one says nothing any more. What may have gone before the restore was another message to the same person.
  await x.wait(25 * HOUR);
  assert.deepEqual(await same(), [[d.id], ['dup.unresolved']]);
});

test('outbound.was: the same words ask also when another signature block stands below them by now', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const words = x.shown(d);
  setBack(x);
  x.channel.block = 'Sam Doe\nAcorn Works, Example Street 2';
  const other = await x.mail({ brief: 'once more' });
  const p = await x.prepare(other, { text: words });
  assert.ok(p.text.endsWith('Street 2'));
  assert.deepEqual([p.earlier.map((e) => e.id), dupRules(p)], [[d.id], ['dup.unresolved']]);
  // Without any block, and other words are another message still.
  await x.tap(other, { action: 'signature', rev: x.now(other).rev, on: false });
  assert.deepEqual(
    (await x.prepare(x.now(other), { text: words })).earlier.map((e) => e.id),
    [d.id],
  );
  assert.deepEqual((await x.prepare(x.now(other), { text: 'Something else entirely.' })).earlier, []);
});

test('outbound.was: what had its yes before asks too when another signature block stands below it by now', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const p = await x.prepare(d);
  x.sign(p);
  setBack(x);
  x.channel.block = 'Sam Doe\nAcorn Works, Example Street 2';
  const other = await x.mail({ brief: 'once more' });
  const q = await x.prepare(other, { text: x.shown(d) });
  assert.ok(q.text !== p.text && q.text.endsWith('Street 2'));
  assert.deepEqual([q.earlier.map((e) => e.id), dupRules(q)], [[p.actionId], ['dup.unresolved']]);
  // Once it went, it is one that went just now.
  await x.send(x.now(other));
  x.channel.block = null;
  const last = await x.prepare(await x.mail({ brief: 'and once more' }), { text: x.shown(d) });
  assert.ok(last.earlier.some((e) => e.id === q.actionId || e.state === 'confirmed'));
});

test('outbound.was: another answer to the same mail lends its words to nobody', async (t) => {
  const x = await outboundStart(t);
  const old = await x.mail();
  const words = x.shown(old);
  setBack(x);
  const thread = x.channel.thread('mail', 'work', {
    ...{ conversation: 't-1', subject: 'The plan', people: [MIRA] },
    messages: [{ id: 'm-1', from: MIRA, at: x.clock.now(), text: 'When does the plan come?' }],
  });
  // Two answers that the owner can choose from. One of them says what was said before.
  const [one, two] = [await x.mail({ thread }), await x.mail({ thread, brief: 'in other words' })];
  assert.deepEqual([one.id === two.id, one.intentId], [false, two.intentId]);
  await x.tap(one, { action: 'edit', rev: x.now(one).rev, text: words });
  const p = await x.prepare(x.now(two), { text: 'Something else entirely.' });
  assert.deepEqual([p.earlier, dupRules(p)], [[], []]);
  // What is typed while it is prepared counts, and not what the card said until then.
  const q = await x.prepare(x.now(two), { text: words });
  assert.deepEqual([q.earlier.map((e) => e.id), dupRules(q)], [[old.id], ['dup.unresolved']]);
});

test('outbound.was: once a draft is deleted, no other card says any more to whom one of its copies went', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const words = x.shown(d);
  setBack(x);
  await x.tap(d, { action: 'reopen', rev: x.now(d).rev });
  const target = x.now(d).target as unknown as JsonObject;
  await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: words, target: { ...target, to: [KIM] } });
  setBack(x);
  // The second message that it was has a number behind its id.
  const second = `${d.id}:1`;
  const other = await x.mail({ brief: 'to Kim', recipients: [{ handle: KIM }] });
  await x.prepare(other, { text: words });
  const said = (): [cards: number, events: number] => [
    x.count(
      `SELECT count(*) AS n FROM cards c, json_each(c.body, '$.earlier') e
       WHERE e.value ->> 'id' = '${second}' AND e.value ->> 'to' IS NOT NULL`,
    ),
    x.count(
      `SELECT count(*) AS n FROM events v, json_each(v.payload, '$.card.body.earlier') e
       WHERE e.value ->> 'id' = '${second}' AND e.value ->> 'to' IS NOT NULL`,
    ),
  ];
  assert.ok(
    said().every((n) => n > 0),
    said().join(),
  );
  const purger = x.port('purger');
  const g = await purger.gather([d.id]);
  await purger.written(x.tx((tx) => purger.begin(tx, g, false)));
  await purger.idle();
  assert.deepEqual(said(), [0, 0]);
  assert.deepEqual(
    x.card(other).body.earlier.map((e) => [e.id, e.to]),
    [[second, undefined]],
    'that there was one is still said',
  );
});

test('outbound.was: a rewrite by the bot takes nothing away of what its draft was', async (t) => {
  const x = await outboundStart(t);
  const thread = x.chat();
  const d = await x.text({ brief: 'the first words' }, { thread });
  const words = x.shown(d);
  setBack(x);
  await x.tap(d, { action: 'reopen', rev: x.now(d).rev });
  const other = 'The plan is on hold, and you will hear from me next week.';
  x.writes(other);
  const replaces = { draftId: d.id, rev: x.now(d).rev };
  const anew = await x.text({ brief: 'the next words', replaces }, { thread });
  const second = x.card(anew).body.text;
  assert.deepEqual([anew.id, second.includes(other)], [d.id, true]);
  setBack(x);
  const ids = async (text: string): Promise<string[]> =>
    (await x.prepare(await x.text({ brief: 'once more' }), { text })).earlier.map((e) => e.id);
  assert.deepEqual([await ids(words), await ids(second)], [[d.id], [`${d.id}:1`]]);
});

test('outbound.was: a yes to one person says nothing of what the draft was for another', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail({ recipients: [{ handle: KIM }] });
  const words = x.shown(d);
  // It was for Kim in the first backup, and in the next one it had its yes for Mira.
  setBack(x);
  await x.tap(d, { action: 'reopen', rev: x.now(d).rev });
  const target = x.now(d).target as unknown as JsonObject;
  await x.tap(d, { action: 'edit', rev: x.now(d).rev, text: words, target: { ...target, to: [MIRA] } });
  const p = await x.prepare(x.now(d));
  x.sign(p, { despite: p.earlier.map((e) => e.id) });
  setBack(x);
  const ids = async (handle: string): Promise<string[]> => {
    const one = await x.mail({ brief: `once more for ${handle}`, recipients: [{ handle }] });
    return (await x.prepare(one, { text: words })).earlier.map((e) => e.id);
  };
  // What had its yes is named by its send, and not a second time by the draft.
  assert.deepEqual([await ids(KIM), await ids(MIRA)], [[d.id], [p.actionId]]);
});

test('outbound.lost_card: a send whose card a restore has closed gets one on which it can be settled', async (t) => {
  const x = await outboundStart(t);
  x.service.mode = 'lose';
  x.service.canLook = false;
  const { d, p } = await signed(x);
  await x.wait(UNDO_MS);
  const { cardId } = x.now(d);
  x.tx((tx) => tx.updateCard(cardId, { state: 'superseded' }));
  await x.crash();
  assert.notEqual(x.now(d).cardId, cardId);
  const { body, state } = x.card(d);
  assert.deepEqual([state, body.state, body.settles], ['open', 'sending', { actionId: p.actionId }]);
  await x.crash();
  assert.equal(
    x.count("SELECT count(*) AS n FROM cards WHERE kind = 'draft'"),
    2,
    'one, and not one more at each start',
  );
});
