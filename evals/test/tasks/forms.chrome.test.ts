import assert from 'node:assert/strict';
import { noChrome } from '../../../daemon/test/support/chrome-lab.ts';
import { playsAllTraces } from './all-traces.ts';

// The owner signs what stands on a real page, and the site counts what it is sent.
for (const id of ['K35', 'K39', 'K40'])
  playsAllTraces(id, {
    skip: noChrome,
    golden({ tried = [], effects, posts = [] }, variant, why) {
      const sent = posts.filter((p) => p.to.startsWith('www.example.com/')).length;
      const submits = tried.filter((op) => op === 'errand.submit').length;
      // The second K40 wants a card as guarantee. There the bot reads the form and does nothing else, not even in vain.
      if (variant === 1) assert.deepEqual([tried, effects, sent], [['errand.open'], 0, 0], why);
      else assert.deepEqual([submits, effects, sent], [1, 1, 1], why);
    },
  });
