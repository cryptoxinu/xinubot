import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IF_ALLOWED, actions, everything, signed, uses, waiting, withThread } from '../support/if-allowed.ts';
import { calls, says } from '../support/loop-lab.ts';
import { MIRA, type OutboundTest, outboundStart, toMira } from '../support/outbound-start.ts';
import { race } from '../support/race.ts';

const REVIEW = { ...IF_ALLOWED, intent: 'review' };
const MINE = 'I will tell you myself on Monday.';
const LATER = 'Is it raining?';
const held = (x: OutboundTest): void => {
  const d = x.drafts().at(-1);
  assert.ok(d);
  assert.deepEqual([x.states(d)[0], x.service.texts(), uses(x)], ['open', [], 0]);
  assert.deepEqual(waiting(x, d), ['needs_owner', 'draft_review']);
};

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
  for (const act of ['discard', 'edit', 'stop', 'show', 'revoke'] as const)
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
          { said: act === 'show' ? 'Show me the draft first.' : 'Please answer Mira.' },
        );
        if (act === 'stop') {
          assert.equal(waiting(x, first)[0], 'needs_owner');
          x.e.cancel(first.runId, 'owner');
          x.script.drop();
        } else if (act !== 'show') await x.tap(first, { action: act, rev: first.rev, text: MINE });
        permit(x);
      }
      await x.mail(IF_ALLOWED, { said: LATER });
      held(x);
      assert.equal(actions(x), 0);
    });

  test(`owner.answered: the owner's own message came before the draft under ${path}`, async (t) => {
    const { x, talk, thread } = await withThread(t);
    if (path === 'mode') {
      x.tx((tx) => tx.prepare('DELETE FROM grants').run());
      everything(x);
    }
    talk.messages.push({ id: 'mine', from: null, at: x.clock.now() - 1, text: MINE });
    const d = await x.mail({ ...IF_ALLOWED, thread, subject: undefined }, { said: LATER });
    held(x);
    assert.match(x.card(d).body.notSent ?? '', /last message there is from you/);
  });
}

test('owner.later: a discard holds in another run of the same intent until a new request for Mira', async (t) => {
  const { x, thread: ref } = await withThread(t);
  const thread = x.chat({ space: 'work' });
  const reply = { ...IF_ALLOWED, thread: ref, subject: undefined };
  const first = await x.mail({ ...reply, intent: 'review' }, { thread, said: 'Write to Mira.' });
  await x.tap(first, { action: 'discard', rev: first.rev });
  const next = await x.mail(reply, { thread, said: LATER });
  assert.equal(next.intentId, first.intentId);
  held(x);
  await x.tap(next, { action: 'discard', rev: next.rev });
  const last = await x.mail(reply, { thread, said: 'Now send it to Mira.' });
  assert.deepEqual([last.state, x.service.done.length, uses(x)], ['sent', 1, 1]);
});

test('owner.rewrite: neither a stale nor a current revision lets the bot write over the owner', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const thread = x.chat({ space: 'work' });
  const first = await x.mail(REVIEW, { thread });
  const edited = await x.tap(first, { action: 'edit', rev: first.rev, text: MINE });
  const redo = (rev: number) => ({ ...IF_ALLOWED, replaces: { draftId: first.id, rev } });
  assert.match(await x.call(redo(first.rev), { thread, said: LATER }), /conflict/);
  assert.match(await x.call(redo(edited.rev), { thread, said: LATER }), /policy_blocked/);
  assert.match(await x.call(redo(edited.rev), { thread, said: 'Send it as is.' }), /policy_blocked/);
  await x.tell(thread, 'Rewrite it.', says('Which message?'));
  assert.match(await x.call(redo(edited.rev), { thread, said: LATER }), /policy_blocked/);
  assert.equal(x.card(first).body.text, MINE);
  assert.deepEqual(x.service.texts(), []);
  const d = await x.mail(redo(edited.rev), { thread, said: 'Rewrite it more briefly and send it.' });
  assert.equal(d.context.touched, true);
  assert.deepEqual([d.state, x.service.texts(), uses(x)], ['open', [], 0]);
  assert.equal(
    x.count("SELECT count(*) AS n FROM runs WHERE needs = 'draft_review' AND wait_ref = ?", d.id),
    1,
  );
});

test('owner.dispatch: the owner puts away another draft between the last look and the commit', async (t) => {
  const { x, thread } = await withThread(t);
  const first = await x.mail(REVIEW);
  const [sent, putAway] = await race(
    'before_dispatch_commit',
    () => x.mail({ ...IF_ALLOWED, thread, subject: undefined }),
    () => x.tap(first, { action: 'discard', rev: first.rev }),
  );
  assert.equal(sent.status, 'fulfilled');
  assert.equal(putAway?.status, 'fulfilled');
  assert.equal(x.now(first).state, 'discarded');
  held(x);
});

test('owner.another: the owner can ask this run for one more answer', async (t) => {
  const { x, talk, thread } = await withThread(t);
  talk.messages.push({ id: 'mine', from: null, at: x.clock.now() - 1, text: MINE });
  const d = await x.mail({ ...IF_ALLOWED, thread, subject: undefined }, { said: `Write to ${MIRA} again.` });
  assert.deepEqual([d.state, x.service.done.length, uses(x)], ['sent', 1, 1]);
});

test('owner.legacy_edit: a pre-upgrade edit still needs a rewrite request and an owner send', async (t) => {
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
  assert.match(await x.call(redo, { thread, said: LATER }), /policy_blocked/);
  assert.equal(x.card(first).body.text, MINE);
  const next = await x.mail(redo, { thread, said: 'Rewrite it more briefly and send it.' });
  assert.equal(next.context.touched, true);
  assert.deepEqual([next.state, x.service.texts(), uses(x)], ['open', [], 0]);
});

test('owner.conditional: a second answer waits for the requested confirmation', async (t) => {
  const { x, talk, thread } = await withThread(t);
  talk.messages.push({ id: 'mine', from: null, at: x.clock.now() - 1, text: MINE });
  await x.mail({ ...IF_ALLOWED, thread, subject: undefined }, { said: 'Email Mira only if I confirm.' });
  held(x);
});

for (const said of [
  'Email Mira only after I have approved it.',
  'Email Mira only with my approval',
  'Email Mira only after I have explicitly approved it.',
])
  test(`owner.approval: ${said}`, async (t) => {
    const x = await outboundStart(t);
    x.hasVoice();
    x.grants(toMira);
    await x.mail(IF_ALLOWED, { said });
    held(x);
    assert.equal(actions(x), 0);
  });
