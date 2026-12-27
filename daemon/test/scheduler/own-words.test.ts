import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asksAlarm } from '../../src/scheduler/own-words.ts';

/** What the owner writes, and the text of the reminder that a model makes of it. */
const ASK: readonly [string, string][] = [
  ['Remind me in 20 minutes to take the pills. Use a real alarm.', 'Take the pills'],
  ['I must not miss my flight, set an alarm for 5:30', 'Flight'],
  ['I must not miss my flight set an alarm for 5:30', 'Flight'],
  ["Don't let me forget my pills at 8, use a real alarm", 'Pills'],
  ['Don’t let me forget my pills at 8 use a real alarm', 'Pills'],
  ["I can't be late: alarm at 6", 'Get up'],
  ['No problem, alarm at 7 please', 'Get up'],
  ['No, set an alarm', 'Get up'],
  ['Never mind the notice, I want an alarm', 'Get up'],
  ['I don’t want a notice, I want an alarm', 'Get up'],
  ['Not just a notice but an alarm for the train at 9', 'Train'],
  ['Wake me with an alarm, not with a notice', 'Wake up'],
  ["Don't forget the alarm for the train at 9", 'Train'],
  ['Cancel my 8:30 a.m. alarm and set an alarm for 9', 'Get up'],
  ['The alarm did not ring yesterday. Set an alarm for 7 again', 'Get up'],
  ['Take the pills at 8, with an alarm. No alarm for the rest', 'Take the pills'],
  ['Flights always with an alarm, from now on', 'flights'],
];
const NOT: readonly [string, string][] = [
  ['Remind me in 20 minutes to feed the cat', 'Feed the cat'],
  ['Remind me in 20 minutes to feed the cat, and no alarm.', 'Feed the cat'],
  ['Remind me at 8 to feed the cat, but please do not use a real alarm for it', 'Feed the cat'],
  ["I don't want an alarm, just remind me at 8", 'Get up'],
  ['I do not need an alarm for the train', 'Train'],
  ['No need to set an alarm for the train', 'Train'],
  ['A notice instead of an alarm', 'Get up'],
  ['Not as an alarm, please', 'Get up'],
  ['No sound or alarm, please', 'Get up'],
  ['Without sound and alarm, please', 'Get up'],
  ['An alarm is not needed', 'Get up'],
  ["The alarm isn't necessary", 'Get up'],
  ['Flights without an alarm, from now on', 'flights'],
  ['Turn the alarm off', 'Get up'],
  ['Cancel my 8:30 alarm', 'Get up'],
  ['Take the pills at 8, with an alarm. Feed the cat at 9, no alarm', 'Feed the cat'],
  // One is wanted and one is not, and nothing tells which.
  ['One with an alarm. The other one without an alarm', 'Get up'],
  // An answer to what a bot proposed is not the owner's own word (rule 50).
  ['Yes please', 'Get up'],
];

test('alarm.named_only: only a no that belongs to the alarm says no', () => {
  for (const [text, about] of ASK) assert.equal(asksAlarm({ text, at: 0, deviceId: '' }, about), true, text);
  for (const [text, about] of NOT) assert.equal(asksAlarm({ text, at: 0, deviceId: '' }, about), false, text);
});
