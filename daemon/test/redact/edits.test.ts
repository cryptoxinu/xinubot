import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editsBetween, moveOffset } from '../../src/redact/edits.ts';

test('edits.between: what was put into a text is told by the two texts, and each sentence keeps its place', () => {
  const texts = [
    ['Use teapot at the desk. Never on a Sunday.', 'Use [vault: Desk] at the desk. Never on a Sunday.'],
    [
      'It is teapot. Go on.\nAnd teapot again. The end.',
      'It is [vault: A b]. Go on.\nAnd [vault: A b] again. The end.',
    ],
    ['Held: [vault: Held back] and so on. Next.', 'Held: teapot and lunch and so on. Next.'],
    [
      'It is teapot kettle. Go on. Then abc.def! So.',
      'It is [vault: Point.me]. Go on. Then [vault: A b]! So.',
    ],
    ['teapot', '[vault: Note]'],
    ['The same. All of it.', 'The same. All of it.'],
  ] as const;
  const sentences = (text: string): [number, number][] =>
    [...text.matchAll(/\S(?:.*?[.!](?=\s|$)|.*)/g)].map((m) => [m.index, m.index + m[0].length]);
  for (const [one, other] of texts)
    for (const [before, after] of [
      [one, other],
      [other, one],
    ] as const) {
      const edits = editsBetween(before, after);
      assert.deepEqual(
        sentences(before).map(([s, e]) => [moveOffset(s, edits, 'start'), moveOffset(e, edits, 'end')]),
        sentences(after),
        before,
      );
    }
});

test('edits.between: a text that is long and all different is one edit', () => {
  const long = (word: string): string => `Same. ${`${word} `.repeat(3_000)}Same.`;
  assert.deepEqual(editsBetween(long('a'), long('b')), [{ start: 6, end: 6 + 5_999, length: 5_999 }]);
});
