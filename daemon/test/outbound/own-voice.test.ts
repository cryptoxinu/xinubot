import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Draft } from '../../src/voices/types.ts';
import { HOUR, IF_ALLOWED, again, codeOf, uses } from '../support/if-allowed.ts';
import { type OutboundTest, WORDS, outboundStart, toMira } from '../support/outbound-start.ts';
import { ownTexts } from '../support/own-texts.ts';

/*
 * A draft in a learned voice carries that voice among its private sources, since it was written from the owner's own texts.
 * How the owner writes is nothing private to whoever gets the message. What those texts say is (rule 31, SEC-145).
 */

const ANN = 'ann@holt.example';
const VOICE = 'voice:work-partner';
/** Seven words of a text to somebody else, which is fewer than the check of the draft calls a copy. */
const QUOTES = 'The plan comes tomorrow, so please leave the side door open.';

const sourcesOf = (x: OutboundTest, d: Draft): string[] =>
  x.store.readTx((r) => x.port('drafts').labelsOf(r, x.now(d))).privateSources.toSorted();
/** The owner's permission for Mira, which says nothing of what is private elsewhere. */
async function start(t: Parameters<typeof outboundStart>[0]): Promise<OutboundTest> {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira, { coversTainted: true });
  return x;
}
async function waits(x: OutboundTest, d: Draft): Promise<void> {
  assert.deepEqual([d.lint.failures, d.context.flags.filter((f) => f !== 'tainted')], [[], []]);
  assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
  assert.equal(codeOf(await again(x, d)), 'needs_approval');
}

test('own_voice.goes: the voice alone keeps no draft at home that says nothing of its samples', async (t) => {
  const x = await start(t);
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual(sourcesOf(x, d), [VOICE]);
  assert.deepEqual([d.context.freeOf, d.context.quoted], ['work-partner', undefined]);
  assert.deepEqual([...x.states(d), uses(x)], ['sent', 'confirmed', 'resolved', 1]);
});

test('own_voice.quotes: a draft that says what a sample says asks', async (t) => {
  const x = await start(t);
  x.writes(QUOTES);
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual([d.context.freeOf, d.context.quoted], [undefined, true]);
  await waits(x, d);
});

test('own_voice.asked_for: the same words go when they were asked for', async (t) => {
  const x = await start(t);
  x.writes(QUOTES);
  const d = await x.draft({ ...IF_ALLOWED, brief: 'the plan comes tomorrow; leave the side door open' });
  assert.deepEqual([d.context.freeOf, x.states(d)[0], uses(x)], ['work-partner', 'sent', 1]);
});

test('own_voice.known: what the bot can have read in an earlier draft is not what was asked for', async (t) => {
  const x = await start(t);
  x.person({ name: 'Ann Lee', handles: [ANN], audience: 'customer' });
  const thread = x.chat({ space: 'work' });
  x.writes(QUOTES);
  const first = { ...IF_ALLOWED, intent: 'review', recipients: [{ handle: ANN }] };
  assert.equal((await x.draft(first, { thread })).context.quoted, true);
  x.writes('Please leave the side door open, as the plan comes tomorrow.');
  const brief = 'leave the side door open, the plan comes tomorrow';
  const d = await x.draft({ ...IF_ALLOWED, brief }, { thread });
  assert.deepEqual(sourcesOf(x, d), [VOICE]);
  await waits(x, d);
});

test('own_voice.others: a second private source beside the voice asks', async (t) => {
  const x = await start(t);
  x.person({ name: 'Ann Lee', handles: [ANN], audience: 'customer' });
  const messages = [{ id: 'm9', from: ANN, at: x.clock.now() - HOUR, text: 'Is the hall free?' }];
  const talk = x.channel.thread('mail', 'work', { conversation: 'c9', people: [ANN], messages });
  const thread = x.chat({ space: 'work' });
  x.writes('Yes, it is.');
  const review = { ...IF_ALLOWED, intent: 'review', subject: undefined, brief: 'yes' };
  await x.draft({ ...review, thread: talk, recipients: [{ handle: ANN }] }, { thread });
  x.writes(WORDS);
  const d = await x.draft(IF_ALLOWED, { thread });
  assert.deepEqual(sourcesOf(x, d), [`${toMira.account}/c9`, VOICE, `${VOICE}:free`]);
  assert.equal(d.context.freeOf, 'work-partner');
  await waits(x, d);
});

test('own_voice.another: the voice of an earlier draft is not the one that this is written in', async (t) => {
  const x = await start(t);
  const team = Object.entries(ownTexts()).map(([path, text]) => [
    path.replace('work-partner', 'work-team'),
    text.replace('audience: customer', 'audience: colleague'),
  ]);
  x.put({ ...ownTexts(), ...(Object.fromEntries(team) as Record<string, string>) });
  x.person({ name: 'Ann Lee', handles: [ANN], audience: 'colleague' });
  const thread = x.chat({ space: 'work' });
  const first = await x.draft({ ...IF_ALLOWED, intent: 'review', recipients: [{ handle: ANN }] }, { thread });
  assert.equal(first.voice, 'work-team');
  x.writes('The kitchen is ready, so you can bring the boxes in tomorrow.');
  const d = await x.draft(
    { ...IF_ALLOWED, brief: 'the kitchen is ready, bring the boxes tomorrow' },
    { thread },
  );
  assert.deepEqual([d.voice, d.context.freeOf], ['work-partner', 'work-partner']);
  assert.deepEqual(sourcesOf(x, d), [VOICE, 'voice:work-team:free']);
  await waits(x, d);
});

test('own_voice.stored: the voice is the one in the store, and a text free of another says nothing of it', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  const d = await x.mail(IF_ALLOWED);
  assert.equal(codeOf(await again(x, d)), 'needs_approval', 'nobody has permitted it yet');
  x.grants(toMira);
  const free = (voice: string, of: string): void =>
    void x.tx((tx) =>
      tx
        .prepare("UPDATE drafts SET voice = ?, context = json_set(context, '$.freeOf', ?) WHERE id = ?")
        .run([voice, of, d.id]),
    );
  for (const [voice, of] of [
    ['work-team', 'work-team'],
    ['work-partner', 'work-team'],
  ] as const) {
    free(voice, of);
    assert.equal(codeOf(await again(x, d)), 'needs_approval', `${voice}, ${of}`);
    assert.equal(x.service.done.length, 0);
  }
  free('work-partner', 'work-partner');
  // Allowed now: what stops it is that the run which asks waits for the owner by now.
  await assert.rejects(again(x, d), /no longer holds the run/);
  assert.deepEqual([x.service.done.length, uses(x)], [0, 0]);
});

test('own_voice.inherited: a free draft cannot explain a voice label that arrived before it', async (t) => {
  const x = await start(t);
  const thread = x.chat({ space: 'work' });
  const labels = { spaces: ['work'], private: true, untrusted: false, privateSources: [VOICE] };
  x.tx((tx) => x.port('labels').add(tx, thread, labels, ''));
  const free = await x.mail({ ...IF_ALLOWED, intent: 'review' }, { thread });
  assert.equal(free.context.freeOf, 'work-partner');
  await x.tap(free, { action: 'discard', rev: free.rev });
  x.writes(QUOTES);
  const brief = 'the plan comes tomorrow, leave the side door open';
  const d = await x.mail({ ...IF_ALLOWED, brief }, { thread, said: 'Answer Mira.' });
  assert.deepEqual([d.context.freeOf, d.context.quoted], [undefined, true]);
  await waits(x, d);
});

test('own_voice.free_again: a free draft alone leaves the next brief usable', async (t) => {
  const x = await start(t);
  const thread = x.chat({ space: 'work' });
  const free = await x.mail({ ...IF_ALLOWED, intent: 'review' }, { thread });
  x.writes(QUOTES);
  const d = await x.mail(
    {
      ...IF_ALLOWED,
      brief: 'the plan comes tomorrow, leave the side door open',
      replaces: { draftId: free.id, rev: free.rev },
    },
    { thread, said: 'Send it.' },
  );
  assert.equal(d.context.freeOf, 'work-partner');
  assert.deepEqual([...x.states(d), uses(x)], ['sent', 'confirmed', 'resolved', 1]);
});

for (const selection of ['changed', 'empty'])
  test(`own_voice.selection: an inherited sample stays private with an ${selection} selection`, async (t) => {
    const x = await start(t);
    const thread = x.chat({ space: 'work' });
    x.writes(QUOTES);
    const first = await x.mail({ ...IF_ALLOWED, intent: 'review' }, { thread });
    assert.equal(first.context.quoted, true);
    await x.tap(first, { action: 'discard', rev: first.rev });
    const other = Object.entries(ownTexts()).map(([path, text]) => [
      path,
      text.replace('leave the side door open', 'call the driver again'),
    ]);
    x.put(Object.fromEntries(other) as Record<string, string>);
    const brief = 'the plan comes tomorrow, leave the side door open';
    const language = selection === 'empty' ? 'Write it in German. ' : '';
    const d = await x.mail({ ...IF_ALLOWED, brief: language + brief }, { thread, said: 'Answer Mira.' });
    assert.equal(d.exemplarIds.length === 0, selection === 'empty');
    assert.ok(sourcesOf(x, d).includes(VOICE));
    assert.equal(d.context.freeOf, undefined);
    assert.deepEqual([d.state, x.service.texts(), uses(x)], ['open', [], 0]);
  });

test('own_voice.history: a clean replacement cannot clear an earlier quotation in the same draft', async (t) => {
  const x = await start(t);
  const thread = x.chat({ space: 'work' });
  x.writes(QUOTES);
  const first = await x.mail({ ...IF_ALLOWED, intent: 'review' }, { thread });
  assert.equal(first.context.quoted, true);
  x.writes(WORDS);
  const replaces = { draftId: first.id, rev: first.rev };
  const d = await x.mail({ ...IF_ALLOWED, replaces }, { thread, said: 'Send it.' });
  assert.equal(d.context.quoted, true);
  await waits(x, d);
});
