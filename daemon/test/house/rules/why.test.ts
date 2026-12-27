import assert from 'node:assert/strict';
import { test } from 'node:test';
import { questionIn } from '../../../src/house/rules/why.ts';

/** What he asks, the thing that he means, how it is, and when. */
const ASKED: readonly [string, string, string, string?][] = [
  ['Why did the hall light go on?', 'the hall light', 'on'],
  ['why did the hall light go on last night?', 'the hall light', 'on', 'last night'],
  ['Why is the hall light on?', 'the hall light', 'on'],
  ['why is the hall light on now', 'the hall light', 'on'],
  ['Why is the hall light still on?', 'the hall light', 'on'],
  ['why was the hall light on yesterday', 'the hall light', 'on', 'yesterday'],
  ['why are the kitchen lights off', 'the kitchen lights', 'off'],
  ['why were the kitchen lights off this morning', 'the kitchen lights', 'off', 'this morning'],
  ['Why did the hall light turn off?', 'the hall light', 'off'],
  ['why did the hall light just turn off', 'the hall light', 'off'],
  ['why did the hall light switch on', 'the hall light', 'on'],
  ['why did the hall light come on again', 'the hall light', 'on'],
  ['why has the hall light gone off', 'the hall light', 'off'],
  ['why was the hall light turned on', 'the hall light', 'on'],
  ['why was the hall light switched off tonight', 'the hall light', 'off', 'tonight'],
  ['Why is the front door unlocked?', 'the front door', 'unlocked'],
  ['why is the front door locked', 'the front door', 'locked'],
  ['why was the front door locked last night?', 'the front door', 'locked', 'last night'],
  ['why did the front door lock', 'the front door', 'locked'],
  ['why did the front door unlock itself', 'the front door unlock itself', ''],
  ['why is the garage open', 'the garage', 'open'],
  ['why is the bedroom blind closed', 'the bedroom blind', 'closed'],
  ['why did the bedroom blind close', 'the bedroom blind', 'closed'],
  ['why did the bedroom blind open this evening', 'the bedroom blind', 'open', 'this evening'],
  ['Who turned on the hall light?', 'the hall light', 'on'],
  ['who turned the hall light on', 'the hall light', 'on'],
  ['who turned the hall light off yesterday?', 'the hall light', 'off', 'yesterday'],
  ['who switched off the heater', 'the heater', 'off'],
  ['who switched the heater off earlier today', 'the heater', 'off', 'earlier today'],
  ['what turned on the hall light', 'the hall light', 'on'],
  ['What turned the hall light off last night?', 'the hall light', 'off', 'last night'],
  ['who locked the front door', 'the front door', 'locked'],
  ['who unlocked the front door today', 'the front door', 'unlocked', 'today'],
  ['who opened the garage', 'the garage', 'open'],
  ['who closed the blinds this morning', 'the blinds', 'closed', 'this morning'],
  ['what opened the bedroom blind', 'the bedroom blind', 'open'],
];
const NONE = [
  ...['turn the hall light on', 'is the hall light on?', 'why is the sky blue', 'why did you do that'],
  ...['who is home', 'what is on', 'why on', 'why is it raining tonight', 'who turned up', ''],
];

test('house.why: forty questions are read as they are meant, and what is none of them is left for the model', () => {
  for (const [words, thing, state, when = null] of ASKED) {
    const q = questionIn(words);
    if (state === '') {
      assert.equal(q, null, words);
      continue;
    }
    assert.deepEqual([q?.thing.join(' '), q?.state, q?.when], [thing, state, when], words);
  }
  for (const words of NONE) assert.equal(questionIn(words), null, words);
});
