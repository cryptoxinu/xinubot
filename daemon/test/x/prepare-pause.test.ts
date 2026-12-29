import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, XLookedAnswer } from '@xinu/proto';
import { alex } from '../support/fake-auth/profiles.ts';
import { resumeUnread } from '../support/used-daemon.ts';
import { type XDesk, refused, xDesk } from '../support/x-desk.ts';

async function resumeAfterRestore({ d }: XDesk): Promise<void> {
  d.store.bumpEpoch('restore', 2, () => undefined);
  await d.phone.snapshot();
  d.signIn();
  await resumeUnread(d.phone);
}

const counts = (x: XDesk) => ({
  reads: x.x.requests.filter((r) => r.method === 'GET').length,
  writes: x.x.writes().length,
  charges: x.booked().length,
});

for (const kind of ['reply', 'correction'] as const)
  test(`x.prepare: a ${kind} waits for review after restore without asking X`, async (t) => {
    const x = await xDesk(t);
    const about =
      kind === 'reply'
        ? { answers: x.x.add({ by: x.other, text: 'When do you open?', names: [x.me.id] }).id }
        : { corrects: x.x.add({ by: x.me, text: 'We open on Sunday.' }).id };
    const draft = await x.draft('We open on Saturday.', about);
    await resumeAfterRestore(x);

    const before = counts(x);
    const text = 'We open on Saturday at noon.';
    const e = await refused(x.prepare(x.card(draft), text), 'policy_blocked');
    assert.equal((e.answer.body['details'] as JsonObject)?.['why'], 'x_must_look');
    assert.deepEqual(counts(x), before);
    assert.equal(x.card(draft).text, text);
    assert.equal(x.card(draft).state, 'open');
  });

test('x.prepare: reviewing one account lets its reply go while another still waits', async (t) => {
  const x = await xDesk(t);
  const other = await x.connect(alex, { use: 'read_write' });
  const own = x.x.add({ by: x.me, text: 'The garden opens tomorrow.' });
  const question = x.x.add({ by: x.other, text: 'What time?', names: [x.me.id] });
  const draft = await x.draft('At noon.', { answers: question.id });
  await resumeAfterRestore(x);
  // What was read for the draft is not of use any more, so its post is asked for once more.
  x.d.later(6 * 60_000);

  const { phone } = x.d;
  const path = `/accounts/${x.account}/x-looked`;
  const before = counts(x);
  const review = (await phone.change('POST', path, {})) as unknown as XLookedAnswer;
  const { reviewId } = review;
  assert.ok(reviewId);
  assert.deepEqual(
    review.posts?.map((p) => p.postId),
    [own.id],
  );
  assert.equal(counts(x).reads, before.reads + 1);
  await phone.change('POST', path, { right: { epoch: review.epoch, reviewId, there: [] } });
  const pending = await phone.change('POST', `/accounts/${other}/x-looked`, {});
  assert.equal(pending['looked'], false);

  const reviewed = counts(x);
  await x.tap(x.card(draft));
  assert.equal(counts(x).reads, reviewed.reads + 1);
  assert.equal(counts(x).writes, before.writes);
  await x.out();
  assert.equal(counts(x).writes, before.writes + 1);
});
