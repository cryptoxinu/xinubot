import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { XLookedAnswer } from '@xinu/proto';
import { Pipeline } from '../../src/voices/pipeline.ts';
import { endDrafts } from '../../src/voices/restored.ts';
import { alex } from '../support/fake-auth/profiles.ts';
import { resumeUnread } from '../support/used-daemon.ts';
import { type Shown, type XDesk, xDesk } from '../support/x-desk.ts';

const counts = (x: XDesk) => ({
  reads: x.x.requests.filter((r) => r.method === 'GET').length,
  writes: x.x.writes().length,
  charges: x.booked().length,
});

// Observe the real jobs. The phone gets its answer before the zero-delay timer runs.
function refresh(t: TestContext, { d }: XDesk, draft: Shown) {
  const look = t.mock.method(Pipeline.prototype, 'look').mock;
  const again = t.mock.method(Pipeline.prototype, 'again').mock;
  return async (action: 'reopen' | 'seen'): Promise<void> => {
    look.resetCalls();
    again.resetCalls();
    if (action === 'reopen') await d.phone.answer(draft.cardId, { action });
    else await d.phone.change('POST', `/cards/${draft.cardId}/seen`, {});
    await d.waited(0);
    assert.equal(look.callCount(), 1);
    assert.equal(look.calls[0]?.arguments[0], draft.draftId);
    await look.calls[0]?.result;
    assert.equal(again.callCount(), action === 'reopen' ? 1 : 0);
    await again.calls[0]?.result;
  };
}

for (const kind of ['reply', 'correction'] as const) {
  const draftOf = (x: XDesk): Promise<Shown> =>
    x.draft(
      'We open on Saturday.',
      kind === 'reply'
        ? { answers: x.x.add({ by: x.other, text: 'When do you open?', names: [x.me.id] }).id }
        : { corrects: x.x.add({ by: x.me, text: 'We open on Sunday.' }).id },
    );

  test(`x.refresh: reopening a stale ${kind} waits for review even when rewriting`, async (t) => {
    const x = await xDesk(t);
    const old = await draftOf(x);
    const { d } = x;
    d.store.bumpEpoch('restore', 2, (tx) => {
      // A change of voice was still waiting for a rewrite when the backup was made.
      const stale = "UPDATE drafts SET context = json_set(context, '$.stale', json('true')) WHERE id = ?";
      tx.prepare(stale).run([old.draftId]);
      endDrafts(tx);
      tx.updateCard(old.cardId, { state: 'expired' });
    });
    await d.phone.snapshot();
    d.signIn();
    await resumeUnread(d.phone);

    const before = counts(x);
    await refresh(t, x, old)('reopen');
    assert.deepEqual(counts(x), before);
    const back = x.cards().find((s) => s.draftId === old.draftId && s.cardId !== old.cardId);
    assert.ok(back?.x?.mustLook);
    assert.equal(back.text, old.text);
    assert.equal(d.host.port('drafts').get(old.draftId).context.stale, true);
  });

  test(`x.refresh: seeing a ${kind} reads only after review of its account`, async (t) => {
    const x = await xDesk(t);
    const { d } = x;
    const other = await x.connect(alex);
    const own = x.x.add({ by: x.me, text: 'Our opening hours.' });
    const draft = await draftOf(x);
    d.store.bumpEpoch('restore', 2, () => undefined);
    await d.phone.snapshot();
    d.signIn();
    await resumeUnread(d.phone);

    const run = refresh(t, x, draft);
    // What was read for the draft is not of use any more, so its post would be asked for once more.
    d.later(6 * 60_000);
    const before = counts(x);
    await run('seen');
    assert.deepEqual(counts(x), before);

    const path = `/accounts/${x.account}/x-looked`;
    const page = (await d.phone.change('POST', path, {})) as unknown as XLookedAnswer;
    const { reviewId } = page;
    assert.ok(reviewId);
    assert.ok(page.posts?.some((p) => p.postId === own.id));
    assert.equal(counts(x).reads, before.reads + 1);
    await d.phone.change('POST', path, { right: { epoch: page.epoch, reviewId, there: [] } });
    const pending = await d.phone.change('POST', `/accounts/${other}/x-looked`, {});
    assert.equal(pending['looked'], false);

    const reviewed = counts(x);
    await run('seen');
    assert.deepEqual(counts(x), {
      reads: reviewed.reads + 1,
      writes: reviewed.writes,
      charges: reviewed.charges + 1,
    });
  });
}
