import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Thought } from '../../../src/calls/line.ts';
import { Pauses } from '../../../src/calls/lines/pauses.ts';
import {
  PIECE,
  RATE,
  Resampler,
  bytesOf,
  fromMuLaw,
  loudness,
  mixed,
  msOf,
  toMuLaw,
} from '../../../src/calls/lines/pcm.ts';
import { askFor } from '../../../src/calls/voices/ask.ts';
import { MOST_ASKED } from '../../../src/calls/voices/port.ts';
import { sameWords } from '../../../src/calls/voices/same.ts';

const pcmOf = (all: readonly number[]): Uint8Array => {
  const made = new DataView(new ArrayBuffer(all.length * 2));
  all.forEach((x, i) => made.setInt16(i * 2, x, true));
  return new Uint8Array(made.buffer);
};
const samplesOf = (pcm: Uint8Array): number[] => {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return Array.from({ length: pcm.byteLength / 2 }, (_, i) => view.getInt16(i * 2, true));
};
/** A tone of this many turns a second. */
const tone = (ms: number, turns = 440, high = 8000, rate = RATE): number[] =>
  Array.from({ length: (ms * rate) / 1000 }, (_, i) =>
    Math.round(high * Math.sin((2 * Math.PI * turns * i) / rate)),
  );

test('sounds.mu_law: the bytes of the telephone network are read and written as its standard has them', () => {
  // G.711: silence is 0xff, and the ends of the scale are 0x80 and 0x00.
  assert.deepEqual([...toMuLaw(pcmOf([0, 32_767, -32_768]))], [0xff, 0x80, 0x00]);
  assert.deepEqual(samplesOf(fromMuLaw(Uint8Array.of(0xff, 0x7f, 0x80, 0x00))), [0, 0, 32_124, -32_124]);
  for (const x of [1, 100, 1000, 5000, 20_000, -1, -100, -1000, -5000, -20_000]) {
    const [back = 0] = samplesOf(fromMuLaw(toMuLaw(pcmOf([x]))));
    assert.ok(
      Math.abs(back - x) <= Math.max(8, Math.abs(x) * 0.04),
      `${String(x)} came back as ${String(back)}`,
    );
  }
});

test('sounds.rate: from one rate to another in pieces it is as long, as loud and as smooth as at once', () => {
  for (const [from, to] of [
    [8000, 16_000],
    [24_000, 16_000],
    [16_000, 8000],
  ] as const) {
    const whole = pcmOf(tone(400, 300, 8000, from));
    const [once, pieces] = [new Resampler(from, to), new Resampler(from, to)];
    const all = once.take(whole);
    const parts: Uint8Array[] = [];
    // An odd number of samples each time, as a network cuts them.
    for (let at = 0; at < whole.length; at += 126) parts.push(pieces.take(whole.subarray(at, at + 126)));
    assert.deepEqual(samplesOf(Buffer.concat(parts)), samplesOf(all), `${String(from)} to ${String(to)}`);
    assert.ok(Math.abs(msOf(all.length, to) - 400) < 2);
    assert.ok(Math.abs(loudness(all) - loudness(whole)) < 0.01);
    const made = samplesOf(all);
    const steepest = Math.max(...made.slice(1).map((x, i) => Math.abs(x - (made[i] ?? 0))));
    assert.ok(steepest < 8000 * ((2 * Math.PI * 300) / to) * 1.2, `a click of ${String(steepest)}`);
  }
});

test('sounds.mixed: two voices are heard together, and the loudest place does not turn over', () => {
  assert.deepEqual(samplesOf(mixed(pcmOf([1, 30_000, -30_000]), pcmOf([2, 30_000]))), [3, 32_767, -30_000]);
});

test('sounds.pauses: a sentence begins with its first sound, a breath does not end it, and silence costs nothing', () => {
  const told: string[] = [];
  let bytes = 0;
  const p = new Pauses({
    begins: () => told.push('begins'),
    hears: (pcm) => (bytes += pcm.length),
    ends: () => told.push('ends'),
  });
  const quiet = (ms: number): void => p.take(new Uint8Array(bytesOf(ms)));
  const speaks = (ms: number): void => p.take(pcmOf(tone(ms)));
  quiet(5000);
  assert.deepEqual([told, bytes, p.silentMs], [[], 0, 5000]);
  speaks(500);
  quiet(300);
  speaks(500);
  assert.deepEqual(told, ['begins']);
  quiet(700);
  assert.deepEqual(told, ['begins', 'ends']);
  // The words, the breath, the pause that ended it, and what was heard right before.
  assert.ok(msOf(bytes) >= 1300 + 600 && msOf(bytes) <= 1300 + 600 + 240 + 60, `${String(msOf(bytes))} ms`);
  const before = bytes;
  // A knock is no word.
  speaks(msOf(PIECE));
  quiet(2000);
  assert.deepEqual([told.length, bytes], [2, before]);
  // Music that never pauses is cut, so that something is written of it.
  speaks(21_000);
  assert.deepEqual(told.slice(2, 4), ['begins', 'ends']);
});

test('voice.same_words: a number may be read as a word, and no word may be another one', () => {
  assert.ok(sameWords("Hi, I'd like a table for 2.", 'Hi I’d like a table for two'));
  assert.ok(sameWords('My number is (312) 555-0167.', 'my number is 3 1 2 5 5 5 0 1 6 7'));
  assert.ok(!sameWords('A table for two.', 'A table for three.'));
  assert.ok(!sameWords('A table for two.', 'Sure! A table for two.'));
  assert.ok(!sameWords('A table for two.', 'A table for'));
});

test('voice.asked: however long a call is, the question stays under its limit, and what was signed stands in it whole', () => {
  const lines = Array.from({ length: 2000 }, (_, i) => ({
    ...{ n: i + 1, who: i % 2 === 0 ? ('them' as const) : ('bot' as const) },
    text: `This is line ${String(i + 1)}, and it says a little.`,
  }));
  const brief = 'May agree to: any time from six to eight.';
  const asked = askFor({ ...{ brief, lines, whispers: ['Ask for the terrace.'] } } as unknown as Thought);
  assert.ok(asked.length <= MOST_ASKED * 3, String(asked.length));
  for (const words of [brief, 'line 2000,', 'Ask for the terrace.', 'It is your turn now.'])
    assert.ok(asked.includes(words), words);
  assert.ok(!asked.includes('line 1,'), 'the oldest go first');
});
