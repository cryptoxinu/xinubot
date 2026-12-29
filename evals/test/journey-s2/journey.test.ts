import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard, JsonObject } from '../../../proto/gen/ts/index.ts';
import { FixtureChannel, accountId } from '../../../daemon/test/fakes/fixture-channel.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import {
  type Shown,
  call,
  cardOf,
  isBrief,
  says,
  writes,
} from '../../../daemon/test/support/fake-telegram/desk.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { tapSend } from '../../../daemon/test/support/mail-daemon.ts';
import { UNDO_MS } from '../../../daemon/test/support/mail-desk.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import { itIsMine, letIn, pairAtHost } from '../../../daemon/test/support/strangers.ts';
import {
  KIM,
  SAM,
  connectTexts,
  drafts,
  given,
  isSent,
  keeps,
  textDesk,
} from '../../../daemon/test/support/text-desk.ts';
import type { WholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';

const MINUTE = 60_000;
const ORDER = "Text Sam that I'm running 20 minutes late for dinner and ask about the table.";
const TEXT = "I'm running 20 minutes late for dinner. Can you grab the table?";
const WORK = 'The fund meets on Friday.';
const dinner = (account: string) =>
  call('draft_message', {
    op: 'draft',
    channel: 'text',
    account,
    recipients: [{ entity: 'Sam' }],
    brief: TEXT,
  });

function friend(d: WholeDaemon, name: string, handle: string): string {
  const id = keeps({ d }, name, handle);
  d.store.tx((tx) =>
    tx.prepare("UPDATE entities SET audience = 'friend', audience_confirmed = 1 WHERE id = ?").run([id]),
  );
  return id;
}

function personal(card: Shown, chat: string): void {
  assert.ok(card.target.channel === 'text');
  assert.deepEqual([card.target.chat, card.target.participants], [chat, [SAM]]);
  assert.deepEqual(card.recipients, [{ name: 'Sam Acorn', handle: SAM }]);
  assert.deepEqual([card.voice, card.voiceReason], ['personal-friend', 'friend in Personal text']);
  assert.equal((card.lint as JsonObject)['passed'], true);
  assert.deepEqual([card.state, card.text, card.withSignature], ['open', TEXT, false]);
}

test('S2.friend: the owner chooses between two friends and signs one text for that chat', async (t) => {
  const x = await textDesk(t);
  const { d, texts } = x;
  const sam = texts.chat([SAM]);
  texts.says(sam, 'Are you on your way?');
  texts.says(texts.chat([KIM]), 'See you later.');
  const account = await connectTexts(x);
  const both = [friend(d, 'Sam Acorn', SAM), friend(d, 'Sam Birch', KIM)];
  const found = await given(x, 'history', { person: 'Sam' });
  assert.match(found, /more than one person/);
  for (const id of both) assert.ok(found.includes(id));
  assert.doesNotMatch(found, /on your way|See you later/);
  const thread = await d.thread();
  d.script.script.answer = (seen) => {
    if (isBrief(seen)) return writes(TEXT);
    return d.rows('SELECT id FROM drafts').length === 0 ? dinner(account) : says('It is on the card.');
  };
  const run = (await d.phone.send(thread, ORDER))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner');
  assert.deepEqual(d.rows('SELECT id FROM drafts'), []);
  const [question] = d.rows("SELECT id, body FROM cards WHERE kind = 'question' AND run_id = ?", run);
  const option = `Sam Acorn (${SAM})`;
  const { options } = JSON.parse(String(question?.['body'])) as { options: string[] };
  assert.deepEqual(options.toSorted(), [option, `Sam Birch (${KIM})`]);
  await d.phone.answer(String(question?.['id']), { option });
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded');
  const card = cardOf(d, 'run_id = ?', run);
  personal(card, sam.chat);
  assert.deepEqual(texts.taken, []);
  const { actionId, floor, choices } = await tapSend(d, card);
  assert.ok(floor && choices.includes('once') && choices.every((c) => c === 'once' || c === 'deny'));
  assert.deepEqual(texts.taken, [], 'the owner can still take it back');
  await d.waited(UNDO_MS + 500);
  await isSent(x, card);
  await d.waited(10 * MINUTE);
  assert.equal(d.rows('SELECT state FROM actions WHERE id = ?', actionId)[0]?.['state'], 'confirmed');
  assert.deepEqual(texts.taken, [{ chat: sam.chat, text: card.text, actionId }]);
});

for (const device of ['phone', 'mac'] as const)
  test(`S2.by_hand_${device}: Messages gets the text on the device in hand and keeps it across a restart`, async (t) => {
    const x = await textDesk(t);
    const { d, texts } = x;
    const sam = texts.chat([SAM]);
    texts.says(sam, 'Where are you?');
    const account = await connectTexts(x);
    friend(d, 'Sam Acorn', SAM);
    const card = await drafts(x, account, [SAM], TEXT, { brief: ORDER });
    personal(card, sam.chat);
    texts.state = { reading: 'ok', sending: 'not_proven' };
    await assert.rejects(tapSend(d, card), /permission_missing/);
    const now = (host: WholeDaemon) => cardOf(host, 'id = ?', card.cardId);
    assert.deepEqual([now(d).canSend, now(d).byHand], ['permission_missing', 'messages']);
    const by = device === 'phone' ? d.phone : await letIn(d, d.phone);
    if (device === 'mac') await itIsMine(d, by);
    const opened = await by.answer(card.cardId, { action: 'handoff', rev: now(d).rev });
    assert.deepEqual([opened['participants'], opened['text']], [[SAM], TEXT]);
    assert.equal(now(d).handoff?.deviceId, by.id);

    const exclusive = async (host: WholeDaemon): Promise<void> => {
      const other = await pairAtHost(host);
      const { rev, state, handoff } = now(host);
      assert.deepEqual([state, handoff?.id, handoff?.deviceId], ['handed_off', opened['id'], by.id]);
      const actions: JsonObject[] = [
        { action: 'edit', rev, text: 'Other words.' },
        { action: 'handoff', rev },
      ];
      for (const action of actions)
        await assert.rejects(other.answer(card.cardId, action), { code: 'conflict' });
      await assert.rejects(
        other.change('POST', `/drafts/${card.draftId}/prepare`, {
          rev,
          text: card.text,
          target: card.target as unknown as JsonObject,
        }),
        { code: 'conflict' },
      );
    };
    await exclusive(d);
    await d.stop();
    const again = { root: d.root, mac: d.mac, secrets: Object.fromEntries(d.mac.secrets) };
    const next = await textDesk(t, { again }, texts);
    await exclusive(next.d);
    texts.says(sam, card.text, { sender: 'owner' });
    await next.d.waited(MINUTE + 1000);
    await isSent(next, card);
    const sent = now(next.d);
    assert.deepEqual([sent.handoff?.state, sent.actionId, texts.taken], ['seen', undefined, []]);
  });

test('S2.spaces: only the text asks when Work hands the owner’s words to Personal', async (t) => {
  const x = await textDesk(t, {
    spaces: ['personal', 'work'],
    without: ['mail'],
    swap: (m) => {
      if (m.name !== 'voices') return m;
      const mail = new FixtureChannel().module(['mail']);
      return { ...m, wire: (h) => void (mail.wire(h), m.wire(h)) };
    },
  });
  const { d, texts } = x;
  const sam = texts.chat([SAM]);
  texts.says(sam, 'What time will you be here?');
  const account = await connectTexts(x);
  friend(d, 'Sam Acorn', SAM);
  const investor = 'dana@fund.example';
  const entries = d
    .rows("SELECT key, value FROM policy_items WHERE kind = 'provider_entry'")
    .map((e) => ({ key: String(e['key']), value: JSON.parse(String(e['value'])) as JsonObject }));
  // Both spaces must allow the receiving model's sign-in before a crossing can be offered for approval.
  const profiles = Object.assign({}, ...entries.map(({ value }) => value['profiles'])) as JsonObject;
  d.store.tx((tx) => {
    for (const { key, value } of entries) {
      signed(tx, {
        kind: 'provider_entry',
        key,
        value: { ...value, profiles, dataClasses: ['public', 'personal', 'work'] },
        at: d.host.clock.now(),
        version: 1,
      });
    }
    FixtureChannel.connect(tx, 'work', 'Work mail', ['mail']);
    tx.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
       VALUES ('ent_00000000000000000000000001', 'work', 'person', 'Dana Reed', ?, 'investor', 1, 'owner', '{}', 0)`,
    ).run([JSON.stringify([investor])]);
  });

  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const work = (thread as { id: string }).id;
  assert.equal(await d.ask(work, WORK), 'succeeded');
  const forward = { op: 'handoff', bot: 'primary', space: 'personal', forwardMessageId: 'last' };
  // Either run may get the next turn after the hand-off. The new thread has only the forwarded order.
  let received = '';
  const script = d.script.script;
  const usual = script.answer ?? assert.fail();
  let gave = false;
  script.answer = (seen) => {
    if (!gave) {
      gave = true;
      return call('task', forward);
    }
    if (isBrief(seen)) return writes(TEXT);
    if (!seen.blocks.some((b) => b.type === 'tool_result')) {
      received = textOf(seen);
      return dinner(account);
    }
    return usual(seen);
  };
  assert.equal(await d.ask(work, ORDER), 'succeeded');
  await until(
    'Personal finished the task',
    () => d.rows("SELECT id FROM tasks WHERE state = 'done'").length === 1,
  );
  script.answer = usual;
  const [message] = d.rows(
    "SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n DESC",
    work,
  );
  const [task] = d.rows('SELECT thread_id, origin, space, body FROM tasks');
  const body = JSON.parse(String(task?.['body'])) as JsonObject;
  assert.deepEqual(
    [task?.['origin'], task?.['space'], body['forwardedMessageId']],
    ['owner', 'personal', message?.['id']],
  );
  assert.ok(received.includes(ORDER) && !received.includes(WORK), received);
  const text = cardOf(d, 'thread_id = ?', String(task?.['thread_id']));
  personal(text, sam.chat);
  assert.deepEqual(
    d.rows("SELECT kind FROM cards WHERE kind IN ('approval', 'question', 'draft')").map((r) => r['kind']),
    ['draft'],
  );
  assert.deepEqual(texts.taken, []);

  // The same bot still writes the investor follow-up in its Work voice.
  x.next.push(
    call('draft_message', {
      op: 'draft',
      channel: 'mail',
      account: accountId('mail', 'work'),
      recipients: [{ handle: investor }],
      subject: 'Our follow-up',
      brief: WORK,
    }),
    writes(WORK),
    says('The follow-up is ready.'),
  );
  assert.equal(
    await d.ask(work, 'Write the investor follow-up to Dana about the fund meeting.'),
    'succeeded',
  );
  const mail = cardOf(d, 'thread_id = ?', work);
  assert.deepEqual([text.voice, mail.voice], ['personal-friend', 'work-investor']);
  assert.ok(mail.text.includes(WORK) && !text.text.includes(WORK));

  x.next.push(call('task', { ...forward, body: WORK }));
  assert.equal(await d.ask(work, ORDER), 'needs_owner');
  const [ask] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  const { floor, target, payload } = JSON.parse(String(ask?.['body'])) as ApprovalCard;
  assert.deepEqual(
    [floor, target['fromSpace'], target['space'], target['crosses']],
    [true, 'work', 'personal', true],
  );
  assert.ok(payload.includes(WORK) && payload.includes(ORDER), payload);
  assert.equal(d.rows('SELECT id FROM tasks').length, 1);
});
