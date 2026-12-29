import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorCode, SendTarget, SignedAuthority, TextState } from '@xinu/proto';
import { membersDigest, newChat } from '../../src/connectors/apple-messages/members.ts';
import { MOST_TEXT, TextSender } from '../../src/connectors/apple-messages/send.ts';
import { type Action, EffectNotApplied } from '../../src/engine/types.ts';
import { XinuError } from '../../src/errors.ts';
import { holdBytes } from '../../src/outbound/senders.ts';
import { textParts } from '../support/text-parts.ts';

const [NORA, KIM] = ['+12125550101', '+12125550102'];

async function sending(t: Parameters<typeof textParts>[0]) {
  const x = await textParts(t);
  const chat = x.texts.chat([NORA]);
  x.texts.says(chat, 'Six or seven?');
  const sender = new TextSender({ store: x.store, helper: x.helper, texts: x.connector });
  const target: SendTarget = {
    ...{ channel: 'text', account: x.account, chat: chat.chat, participants: [NORA] },
    ...{ membersDigest: membersDigest([NORA]), attachments: [] },
  };
  let n = 0;
  const action = (more: Partial<Action> = {}): [Action, SignedAuthority] => {
    const id = `act_${String(++n).padStart(26, '0')}`;
    const a = {
      ...{ id, account: x.account, space: 'work', binding: 1, tool: 'draft_message', operation: 'send' },
      ...{ target, machine: 'host', digest: 'x', labels: {}, facts: {}, ...more },
    } as unknown as Action;
    holdBytes(a, new TextEncoder().encode('Six.'));
    const body = JSON.stringify({ v: 1, kind: 'approval', actionId: id });
    return [a, { kind: 'approval', body, keyId: 'k', signature: 's' }];
  };
  const send = ([a, authority]: [Action, SignedAuthority | null], signal = new AbortController().signal) =>
    sender.send(a, 'key', authority, signal);
  return { ...x, chat, sender, target, action, send };
}

test('texts.can_send: each thing that stands in the way has its own word', async (t) => {
  const x = await sending(t);
  const { sender, target, texts } = x;
  assert.equal(await sender.canSend(target), 'ok');
  assert.equal(
    await sender.canSend(target, new TextEncoder().encode('x'.repeat(MOST_TEXT + 1))),
    'too_large',
  );
  const file = { ...target, attachments: [{ name: 'a.pdf', sha256: 'x', size: 1 }] } as SendTarget;
  assert.equal(await sender.canSend(file), 'unsupported');
  assert.equal(await sender.canSend({ ...target, chat: newChat(KIM) }), 'unsupported');
  const table: [TextState, string][] = [
    // It is signed all the same, and goes once the Mac is unlocked.
    [{ reading: 'ok', sending: 'host_locked' }, 'ok'],
    [{ reading: 'ok', sending: 'cannot_read' }, 'permission_missing'],
    [{ reading: 'ok', sending: 'switched_off' }, 'permission_missing'],
    [{ reading: 'ok', sending: 'not_proven' }, 'permission_missing'],
    [{ reading: 'permission_missing', sending: 'ok' }, 'permission_missing'],
  ];
  for (const [state, word] of table) {
    texts.state = state;
    assert.equal(await sender.canSend(target), word, JSON.stringify(state));
    assert.equal(
      await sender.waitsFor(target),
      state.sending === 'host_locked' ? 'host_locked' : null,
      JSON.stringify(state),
    );
  }
});

test('texts.membership: the target that is compared before a send has whoever is in the chat now', async (t) => {
  const x = await sending(t);
  assert.deepEqual(await x.sender.liveTarget(x.target), x.target);
  x.chat.members.push(KIM);
  const live = await x.sender.liveTarget(x.target);
  assert.ok(live.channel === 'text' && live.membersDigest === membersDigest([NORA, KIM]));
  x.texts.chats.length = 0;
  await assert.rejects(x.sender.liveTarget(x.target));
});

test('texts.send_once: a refusal before Messages has it is a no; what comes after leaves it open, and one action goes once', async (t) => {
  const x = await sending(t);
  const { texts, action, send, sender } = x;
  const first = action();
  assert.equal((await send(first)).level, 'read_back');
  const seen = await sender.readBack(first[0]);
  assert.ok(typeof seen === 'object' && seen !== null && 'level' in seen && seen.level === 'read_back');
  await assert.rejects(send(first), (e) => !(e instanceof EffectNotApplied), 'nobody may call it a no');
  assert.equal(texts.taken.length, 1);

  for (const state of ['host_locked', 'switched_off', 'not_proven', 'cannot_read'] as const) {
    texts.state = { reading: 'ok', sending: state };
    await assert.rejects(send(action()), EffectNotApplied, state);
  }
  texts.state = { reading: 'ok', sending: 'ok' };
  // The list could not be read before the text was handed over, so nothing left.
  texts.isBusy = true;
  await assert.rejects(send(action()), EffectNotApplied);
  texts.isBusy = false;
  assert.equal(texts.taken.length, 1);
  for (const after of ['timeout', 'tool_failed', 'delivery_unknown'] as ErrorCode[]) {
    texts.after = after;
    const lost = action();
    await assert.rejects(
      send(lost),
      (e) => e instanceof XinuError && !(e instanceof EffectNotApplied),
      after,
    );
    assert.equal(await sender.readBack(lost[0]), null);
  }
  assert.equal(texts.taken.length, 4);
});

test('texts.arrives: what Messages keeps is neither sent nor not, until the list says which', async (t) => {
  const { texts, action, send, sender } = await sending(t);
  texts.isOffline = true;
  const signed = action();
  const [a] = signed;
  assert.equal((await send(signed)).ref['unseen'], true);
  const state = async (): Promise<unknown> => {
    const said = await sender.readBack(a);
    return typeof said === 'object' && said !== null && 'state' in said ? said.state : said;
  };
  assert.equal(await state(), 'unsure');
  texts.ends(a.id, 'not_delivered');
  assert.equal(await state(), 'not_delivered');
  texts.ends(a.id, 'sent');
  const said = await sender.readBack(a);
  assert.ok(typeof said === 'object' && said !== null && 'level' in said);
});

test('texts.send_once: without a signature of its own, for another sign-in, paused or stopped, nothing is handed over', async (t) => {
  const x = await sending(t);
  const { texts, action, send, p } = x;
  const [a] = action();
  await assert.rejects(send([a, null]), EffectNotApplied);
  await assert.rejects(send(action({ binding: 2 })), EffectNotApplied);
  await assert.rejects(send(action({ space: 'personal' })), EffectNotApplied);
  await assert.rejects(send(action(), AbortSignal.abort()), EffectNotApplied);
  p.tx((tx) => void tx.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([x.account]));
  await assert.rejects(send(action()), EffectNotApplied);
  assert.ok(!texts.asked.includes('send'));
});
