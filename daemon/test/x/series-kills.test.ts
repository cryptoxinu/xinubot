import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { onPhone, postings, standing, xDesk } from '../support/x-desk.ts';
import { BOUND, KILLS, killsAt } from '../support/x-kills.ts';

const PARTS = ['One: the soil.', 'Two: the seeds.', 'Three: the water.'];

for (const n of [1, 2, 3])
  for (const k of KILLS)
    test(
      `x.series_crash: killed ${k.name}, at post ${n} of 3: none goes twice, and nothing after the doubt`,
      BOUND,
      async (t) => {
        const x = await xDesk(t);
        const text = PARTS.join('\n---\n');
        const s = await x.draft(text);
        await x.d.phone.snapshot();
        const { ended } = await killsAt(x, k, n);
        const p = await x.tap(s, text);
        await ended;
        x.x.before = () => Promise.resolve();
        const asked = postings(x.x);
        const has = k.at === 'after' || k.fault === 'after_effect_call' ? n : n - 1;
        assert.deepEqual(standing(x), PARTS.slice(0, has));
        assert.equal(asked, k.fault === 'after_dispatch_commit' ? n - 1 : n);

        await x.process();
        const isKnown = k.fault !== undefined;
        const now = await onPhone(x.d, s.cardId, 'where it has stopped', (c) =>
          isKnown ? c.state === 'sent' || (c.state === 'open' && has === 0) : c.settles !== undefined,
        );
        if (!isKnown) assert.deepEqual(now.settles, { actionId: p.series?.members[n - 1]?.actionId ?? '' });
        await wait(3_000);
        // One whose stand is certain may be followed by the next, and no text stands there twice.
        const all = standing(x);
        assert.equal(new Set(all).size, all.length, 'one stands there twice');
        assert.deepEqual(all, PARTS.slice(0, all.length));
        if (!isKnown) assert.equal(postings(x.x), asked, 'something went after the doubt');
      },
    );
