import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIGESTS, SETS, digest, named, question } from './sets.ts';

test('sets.unchanged', () => {
  for (const [file, expected] of Object.entries(DIGESTS)) assert.equal(digest(file), expected, file);
  assert.deepEqual(
    Object.values(SETS).map((s) => s.length),
    [176, 174, 110],
  );
  const texts = Object.values(SETS).flatMap((s) => s.map((c) => c.text));
  assert.equal(new Set(texts).size, texts.length, 'answers are looked up by message');
});

test('the question is the one of run-reader.ts, whole', () => {
  assert.match(question(), /^You read one message .* If there is none, answer NONE\.$/);
  assert.equal(question().split("'").length, 1);
});

test('a value is found again with and without a list sign', () => {
  assert.deepEqual(named('pin is 4471', '- 4471'), [{ start: 7, end: 11 }]);
  assert.deepEqual(named('nothing here', 'NONE'), []);
});
