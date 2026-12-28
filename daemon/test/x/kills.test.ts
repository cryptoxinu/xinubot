import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onPhone, postings, refused, settle, standing, xDesk } from '../support/x-desk.ts';
import { BOUND, KILLS, killsAt, quiet } from '../support/x-kills.ts';
import { Website } from '../support/x-website.ts';

const TEXT = 'The garden is open on Sunday.';

for (const k of KILLS)
  test(`x.post_once: killed ${k.name}, it goes no second time`, BOUND, async (t) => {
    const x = await xDesk(t);
    const s = await x.draft(TEXT);
    const copy = await x.draft(TEXT);
    await x.d.phone.snapshot();
    const { ended } = await killsAt(x, k);
    const { actionId } = await x.tap(s, TEXT);
    await ended;
    const asked = postings(x.x);
    const stands = standing(x).length;
    assert.deepEqual(
      [asked, stands],
      k.fault === 'after_dispatch_commit' ? [0, 0] : [1, k.at === 'before' ? 0 : 1],
    );
    x.x.before = () => Promise.resolve();

    await x.process();
    if (k.fault === 'after_effect_call') {
      // Our own claim knows that X has taken it.
      await onPhone(x.d, s.cardId, 'that it stands', (c) => c.state === 'sent');
      await quiet(x, 1);
      return;
    }
    if (k.fault === 'after_dispatch_commit') {
      // Nothing had left, and that is certain, for the claim comes before the first byte.
      await onPhone(x.d, s.cardId, 'that it is open again', (c) => c.state === 'open');
      await quiet(x, 0);
      return;
    }
    const now = await onPhone(x.d, s.cardId, 'that nobody knows', (c) => c.settles !== undefined);
    assert.deepEqual([now.state, now.settles], ['sending', { actionId }]);
    await refused(x.prepare(copy, TEXT), 'duplicate_unresolved');
    await quiet(x, 1);
    // The owner has looked there, and then the one ordinary post goes.
    await settle(x.d, actionId, stands === 1 ? 'confirmed' : 'failed');
    await onPhone(x.d, s.cardId, 'what became of it', (c) => c.state === (stands === 1 ? 'sent' : 'open'));
    await quiet(x, 1);
  });

test(
  'x.hold: a daemon that ends right after a press in the browser leaves a doubt that holds everything like it',
  BOUND,
  async (t) => {
    const x = await xDesk(t);
    const site = new Website(x);
    const s = await x.draft(TEXT);
    await x.d.phone.snapshot();
    site.press(TEXT);
    assert.deepEqual(
      x.d.rows('SELECT "from", state FROM x_holds').map((h) => [h['from'], h['state']]),
      [['browser', 'claimed']],
    );
    // Nobody writes anything more of it, as after a kill.
    await x.process();
    const e = await refused(x.prepare(s, TEXT), 'duplicate_unresolved');
    assert.match(e.message, /was posted on X’s website from here, and nobody knows/);
    const now = await onPhone(x.d, s.cardId, 'the draft', () => true);
    await refused(x.open(now), 'duplicate_unresolved');
    await quiet(x, 0);
  },
);
