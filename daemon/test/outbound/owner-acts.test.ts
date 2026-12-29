import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { Visibility } from '../../src/gateway/private.ts';
import { messageOf as pushOf } from '../../src/gateway/push/words.ts';
import type { ProposedAction } from '../../src/policy/types.ts';
import { type OrderAnswer, ownerOrder } from '../../src/voices/owner-acts.ts';
import { soon } from '../support/engine-start.ts';
import {
  IF_ALLOWED,
  actions,
  everything,
  signed,
  told,
  uses,
  waiting,
  withThread,
} from '../support/if-allowed.ts';
import { calls, says } from '../support/loop-lab.ts';
import { MIRA, type OutboundTest, outboundStart, toMira } from '../support/outbound-start.ts';
import { race } from '../support/race.ts';
import { DEVICE } from '../support/temp-store.ts';
import { speaks } from '../support/who-asks.ts';

const REVIEW = { ...IF_ALLOWED, intent: 'review' };
const MINE = 'I will tell you myself on Monday.';
const LATER = 'Is it raining?';
const held = (x: OutboundTest): void => {
  const d = x.drafts().at(-1);
  assert.ok(d);
  assert.deepEqual([x.states(d)[0], x.service.texts(), uses(x)], ['open', [], 0]);
  assert.deepEqual(waiting(x, d), ['needs_owner', 'draft_review']);
};

const messageOf = (x: OutboundTest, runId: string): string =>
  String(
    x.store.readTx((r) =>
      r.prepare("SELECT id FROM messages WHERE run_id = ? AND role = 'owner' ORDER BY n DESC").get([runId]),
    )?.['id'],
  );
/** Somebody can say whether the owner has ordered it: by the message of this run, or by that one. Gives what was asked. */
function answers(
  t: TestContext,
  x: OutboundTest,
  answer: OrderAnswer['answer'],
  message?: string,
  figures?: string[],
): ProposedAction[] {
  const asked: ProposedAction[] = [];
  const before = { ...ownerOrder };
  t.after(() => Object.assign(ownerOrder, before));
  ownerOrder.of = (act) => {
    asked.push(act);
    return Promise.resolve(
      answer === 'ordered'
        ? {
            ...{ answer, message: message ?? messageOf(x, act.runId) },
            ...(figures === undefined ? {} : { figures }),
          }
        : { answer },
    );
  };
  return asked;
}

// Rule 31. These are the two authorities. A grant also works when nobody is there (routine, trigger or child).
for (const path of ['grant', 'mode'] as const) {
  const permit = (x: OutboundTest): void => {
    if (path === 'grant') x.grants(toMira);
    else everything(x);
  };
  test(`owner.same_run: a second call after a discard under ${path}`, async (t) => {
    const { x, args } = await (async () => {
      if (path === 'grant') {
        const { x, thread } = await withThread(t);
        return { x, args: { ...IF_ALLOWED, thread } };
      }
      const x = await outboundStart(t);
      x.hasVoice();
      permit(x);
      return { x, args: IF_ALLOWED };
    })();
    const draft = calls({ name: 'draft_message', args: { op: 'draft', ...args } });
    x.channel.during = async (asked) => {
      const [d] = x.drafts();
      if (asked !== 'canSend' || d === undefined) return;
      x.channel.during = null;
      await x.tap(d, { action: 'discard', rev: d.rev });
    };
    await x.tell(x.chat({ space: 'work' }), 'Answer Mira.', draft, draft, says('Done.'));
    const [first, second] = x.drafts();
    assert.ok(first && second && first.runId === second.runId);
    assert.equal(first.state, 'discarded');
    held(x);
  });
  for (const act of ['discard', 'edit', 'stop', 'revoke'] as const)
    test(`owner.table: ${path} after ${act}`, async (t) => {
      const { x, thread } = await withThread(t);
      x.tx((tx) => tx.prepare('DELETE FROM grants').run());
      if (act === 'revoke') {
        if (path === 'grant') {
          const grant = x.grants(toMira);
          x.tx((tx) => x.port('grants').revoke(tx, grant, 'owner'));
        } else {
          everything(x);
          signed(x, 'bot_permission', 'primary.mode', 'ask');
        }
      } else {
        // A different conversation with the same reader, so the earlier open card alone cannot hold the new one.
        const first = await x.mail(
          { ...(act === 'stop' ? IF_ALLOWED : REVIEW), thread, subject: undefined },
          { said: 'Please answer Mira.' },
        );
        if (act === 'stop') {
          assert.equal(waiting(x, first)[0], 'needs_owner');
          x.e.cancel(first.runId, 'owner');
          x.script.drop();
        } else await x.tap(first, { action: act, rev: first.rev, text: MINE });
        permit(x);
      }
      await x.mail(IF_ALLOWED, { said: LATER });
      held(x);
      assert.equal(actions(x), 0);
    });

  test(`owner.answered: after their own message a bot sends no second one by itself under ${path}`, async (t) => {
    const { x, talk, thread } = await withThread(t);
    if (path === 'mode') {
      x.tx((tx) => tx.prepare('DELETE FROM grants').run());
      everything(x);
    }
    talk.messages.push({ id: 'mine', from: null, at: x.clock.now() - 1, text: MINE });
    const args = { op: 'draft', ...IF_ALLOWED, thread: { ...thread } };
    // Not a word of it is the owner's.
    const pasted: MessageBlock = { type: 'text', text: 'Write to Mira again.', inputKind: 'pasted' };
    await x.tell(x.chat({ space: 'work' }), [pasted], calls({ name: 'draft_message', args }), says('Done.'));
    held(x);
    const d = x.drafts().at(-1);
    assert.ok(d);
    assert.match(x.card(d).body.notSent ?? '', /last message there is from you/);
  });
}

test('owner.later: a discard holds in every later run, whatever is said there, until the owner sends one', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const thread = x.chat({ space: 'work' });
  const first = await x.mail(REVIEW, { thread, said: 'Write to Mira.' });
  await x.tap(first, { action: 'discard', rev: first.rev });
  const next = await x.mail(IF_ALLOWED, { thread, said: 'Now send it to Mira.' });
  held(x);
  assert.match(x.card(next).body.notSent ?? '', /put away, changed or stopped an earlier one/);
  // In other words, as the same text is never sent twice without a question.
  await x.send(next, { text: 'The plan is ready, and I will bring it to you.' });
  assert.deepEqual([x.now(next).state, uses(x)], ['sent', 0]);
  // Its run hears of that and ends, or it would take the turns of the next one.
  await soon(x, 'the run of the mail is over', () => waiting(x, next)[0] === 'succeeded');
  // In a chat of its own and in other words, as a second mail for the same request is a copy of the first.
  x.writes('My notes are done, and you get them from me this week.');
  const last = await x.mail(IF_ALLOWED, { said: LATER });
  const why = String(x.card(last).body.notSent);
  assert.deepEqual([last.state, x.service.done.length, uses(x)], ['sent', 2, 1], why);
});

test('owner.told: the next one waits because they put one away, and they are told of it at once, with the reason', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const first = await x.mail(REVIEW);
  await x.tap(first, { action: 'discard', rev: first.rev });
  const next = await x.mail(IF_ALLOWED, { said: LATER });
  held(x);
  assert.ok(speaks(x, next), 'although the work may only fill the inbox');
  const line = (d: typeof next): string | undefined =>
    x.store.readTx((r) => pushOf(r, `card:${d.cardId}`, new Visibility(r, DEVICE), () => undefined))?.body;
  assert.equal(
    line(next),
    `Xinu Bot did not send this by itself. You put away, changed or stopped an earlier one like it, so this one is yours to send. Once you have, the next may go by itself. ${x.card(next).body.text.replace(/\s+/g, ' ')}`,
  );
});

test('owner.rewrite: only after a word of the owner may a bot write over them, and it never sends that itself', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const thread = x.chat({ space: 'work' });
  const first = await x.mail(REVIEW, { thread });
  const edited = await x.tap(first, { action: 'edit', rev: first.rev, text: MINE });
  const redo = (rev: number) => ({ ...IF_ALLOWED, replaces: { draftId: first.id, rev } });
  assert.match(await x.call(redo(first.rev), { thread, said: LATER }), /conflict/);
  const args = { op: 'draft', ...redo(edited.rev) };
  const others: MessageBlock[] = [
    { type: 'text', text: 'What do you make of this?', inputKind: 'typed' },
    { type: 'text', text: 'Rewrite it and send it.', inputKind: 'pasted' },
  ];
  await x.tell(thread, others, calls({ name: 'draft_message', args }), says('Done.'));
  assert.match(told(x), /policy_blocked/);
  assert.equal(x.card(first).body.text, MINE);
  const d = await x.mail(redo(edited.rev), { thread, said: 'Rewrite it more briefly and send it.' });
  assert.equal(d.context.touched, true);
  assert.deepEqual([d.state, x.service.texts(), uses(x)], ['open', [], 0]);
  assert.equal(
    x.count("SELECT count(*) AS n FROM runs WHERE needs = 'draft_review' AND wait_ref = ?", d.id),
    1,
  );
});

for (const said of ['ordered', 'nobody could say'] as const)
  test(`owner.dispatch: the owner puts away another draft between the last look and the commit: ${said}`, async (t) => {
    const { x, thread } = await withThread(t);
    const first = await x.mail(REVIEW);
    const asked = answers(t, x, said);
    const [sent, putAway] = await race(
      'before_dispatch_commit',
      () => x.mail({ ...IF_ALLOWED, thread, subject: undefined }),
      () => x.tap(first, { action: 'discard', rev: first.rev }),
    );
    assert.equal(sent.status, 'fulfilled');
    assert.equal(putAway?.status, 'fulfilled');
    assert.equal(x.now(first).state, 'discarded');
    assert.equal(asked.length, 1);
    held(x);
  });

test('owner.another: the owner can ask this run for one more answer', async (t) => {
  const { x, talk, thread } = await withThread(t);
  talk.messages.push({ id: 'mine', from: null, at: x.clock.now() - 1, text: MINE });
  const d = await x.mail({ ...IF_ALLOWED, thread, subject: undefined }, { said: `Write to ${MIRA} again.` });
  assert.deepEqual([d.state, x.service.done.length, uses(x)], ['sent', 1, 1]);
});

test('owner.legacy_edit: what the owner edited before the upgrade still needs their own Send', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const thread = x.chat({ space: 'work' });
  const first = await x.mail(REVIEW, { thread });
  const edited = await x.tap(first, { action: 'edit', rev: first.rev, text: MINE });
  // 0177 set acted, but these editors had no touched bit.
  x.tx((tx) =>
    tx.prepare("UPDATE drafts SET context = json_remove(context, '$.touched') WHERE id = ?").run([first.id]),
  );
  assert.equal(x.now(first).context.untouched, false);
  const redo = { ...IF_ALLOWED, replaces: { draftId: first.id, rev: edited.rev } };
  const next = await x.mail(redo, { thread, said: 'Rewrite it more briefly and send it.' });
  assert.equal(next.context.touched, true);
  assert.deepEqual([next.state, x.service.texts(), uses(x)], ['open', [], 0]);
});

for (const [said, before, state] of [
  ['ordered', 'discard', 'sent'],
  ['nobody could say', 'discard', 'open'],
  ['not', 'nothing', 'open'],
  ['nobody could say', 'nothing', 'sent'],
] as const)
  test(`owner.order: ${said}, after ${before}`, async (t) => {
    const x = await outboundStart(t);
    x.hasVoice();
    x.grants(toMira);
    if (before === 'discard') {
      const first = await x.mail(REVIEW);
      await x.tap(first, { action: 'discard', rev: first.rev });
    }
    const asked = answers(t, x, said);
    const d = await x.mail(IF_ALLOWED, { said: LATER });
    assert.deepEqual([d.state, uses(x)], [state, state === 'sent' ? 1 : 0]);
    assert.deepEqual(
      asked.map((a) => [a.runId, a.intentId, a.operation]),
      [[d.runId, d.intentId, 'send']],
    );
  });

const BUDGET = 'Tell Mira that the budget is $50k.';
for (const [name, answer, said, pointed, state] of [
  ['one that they wrote', 'ordered', BUDGET, undefined, 'sent'],
  ['one that they point to', 'ordered', 'Tell Mira the number in the board mail.', ['$50k'], 'sent'],
  ['one that they did not name', 'ordered', 'Answer Mira.', undefined, 'open'],
  ['another one', 'ordered', 'Tell Mira that the budget is $40k.', ['$40k'], 'open'],
  ['no order', 'not', BUDGET, undefined, 'open'],
  ['nobody to ask', 'nobody could say', BUDGET, undefined, 'open'],
] as const)
  test(`owner.figure: a figure that nobody has approved, with ${name}`, async (t) => {
    const x = await outboundStart(t);
    x.hasVoice();
    x.grants(toMira);
    x.writes('The budget is $50k, and the plan stands.');
    const asked = answers(t, x, answer, undefined, pointed === undefined ? undefined : [...pointed]);
    const d = await x.mail({ ...IF_ALLOWED, brief: 'the budget is $50k, and the plan stands' }, { said });
    assert.deepEqual([d.state, uses(x)], [state, state === 'sent' ? 1 : 0], String(x.card(d).body.notSent));
    assert.deepEqual(
      asked.map((a) => a.figures),
      [['$50k']],
    );
  });

test('owner.order: what they put away after they had ordered it still holds', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const first = await x.mail(REVIEW);
  const old = messageOf(x, first.runId);
  await x.tap(first, { action: 'discard', rev: first.rev });
  answers(t, x, 'ordered', old);
  const d = await x.mail(IF_ALLOWED, { said: LATER });
  held(x);
  assert.match(x.card(d).body.notSent ?? '', /put away, changed or stopped an earlier one/);
});
