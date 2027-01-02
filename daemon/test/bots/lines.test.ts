import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { diffOf, hunksOf, linesOf, merged, mergedKeeping, mergedTaking } from '../../src/bots/git/lines.ts';
import { gitIn } from '../support/real-git.ts';
import { randomFrom, tempRoot } from '../support/temp-store.ts';

const patched = (a: string, b: string): string => {
  const [old, out] = [linesOf(a), [] as string[]];
  let at = 0;
  for (const h of hunksOf(old, linesOf(b))) {
    out.push(...old.slice(at, h.from), ...h.lines);
    at = h.to;
  }
  return [...out, ...old.slice(at)].join('');
};
const some = (random: (n: number) => number, most: number): string =>
  Array.from({ length: random(most) }, () => `${'abcde'[random(5)] ?? ''}\n`).join('');

test('home.lines_differ', () => {
  const random = randomFrom(3);
  for (let i = 0; i < 2000; i++) {
    const [a, b] = [some(random, 14), some(random, 14)];
    assert.equal(patched(a, b), b, JSON.stringify([a, b]));
  }
  const long = Array.from({ length: 9000 }, (_, i) => `${i}\n`).join('');
  assert.equal(patched(long, long.replaceAll('1', 'x')), long.replaceAll('1', 'x'));
  assert.deepEqual(hunksOf(['a\n', 'b\n', 'c\n'], ['a\n', 'c\n']), [{ from: 1, to: 2, lines: [] }]);
});

test('home.lines_merge', () => {
  const base = 'a\nb\nc\nd\ne\nf\n';
  assert.equal(merged(base, 'A\nb\nc\nd\ne\nf\n', 'a\nb\nc\nd\ne\nF\n'), 'A\nb\nc\nd\ne\nF\n');
  assert.equal(merged(base, 'a\nb\nX\nd\ne\nf\n', 'a\nb\nY\nd\ne\nf\n'), null);
  assert.equal(merged(base, 'a\nb\nX\nd\ne\nf\n', 'a\nb\nX\nd\ne\nf\n'), 'a\nb\nX\nd\ne\nf\n');
  assert.equal(merged(base, `${base}g\n`, base), `${base}g\n`);
});

test('home.lines_merge: taken as theirs where both changed the same, and everything else of mine stays', () => {
  const base = 'a\nb\nc\nd\ne\nf\n';
  const theirs = 'a\nb\nY\nd\ne\nF\n';
  assert.equal(mergedTaking(base, 'A\nb\nX\nd\ne\nf\ng\n', theirs), 'A\nb\nY\nd\ne\nF\ng\n');
  assert.equal(mergedTaking(base, `${base}g\n`, `${base}g\n`), `${base}g\n`, 'the same line is there once');
  assert.equal(mergedTaking(base, `${base}g\n`, `${base}h\n`), `${base}g\nh\n`, 'both put in a line');
  assert.equal(mergedTaking(base, `${base}g\n`, 'a\nb\nc\nd\ne\nF'), 'a\nb\nc\nd\ne\nF\ng\n');
});

test('home.lines_merge: with all that either has put in, where one of them may have taken a line away', () => {
  const base = 'a\nb\nc\n';
  assert.equal(mergedKeeping(base, 'a\nX\nc\n', 'a\nY\nc\n'), 'a\nX\nY\nc\n');
  assert.equal(mergedKeeping(base, 'a\nc\n', 'a\nb\nc\nd\n'), 'a\nc\nd\n');
  assert.equal(
    mergedKeeping(base, `${base}d\n`, `${base}d\ne\n`),
    `${base}d\ne\n`,
    'a line of both is there once',
  );
  assert.equal(mergedKeeping('a\nb', 'a\nb', 'a\nb\nc'), 'a\nb\nc');
  assert.equal(mergedKeeping(base, '', `${base}d\n`), 'd\n');
});

test('home.diff_applies_with_git', (t) => {
  const dir = tempRoot(t);
  mkdirSync(dir, { recursive: true });
  const random = randomFrom(11);
  for (let i = 0; i < 12; i++) {
    const [a, b] = [`x\n${some(random, 30)}`, `x\n${some(random, 30)}`];
    if (a === b) continue;
    writeFileSync(join(dir, 'f'), a);
    writeFileSync(join(dir, 'p'), diffOf('f', a, b));
    gitIn(dir, 'apply', '-p0', 'p');
    assert.equal(
      gitIn(dir, 'hash-object', 'f'),
      (writeFileSync(join(dir, 'g'), b), gitIn(dir, 'hash-object', 'g')),
    );
  }
  assert.match(diffOf('f', null, 'a\n'), /^--- \/dev\/null\n\+\+\+ f\n@@ -0,0 \+1,1 @@\n\+a\n$/);
});

test('home.long_texts: a file of the greatest length has a difference and is joined', () => {
  const lines = '\n'.repeat(280_000);
  assert.equal(merged(lines, `a${lines}`, `${lines}b`), `a${lines}b`);
  assert.equal(
    diffOf('f', null, lines).length,
    2 * 280_000 + '--- /dev/null\n+++ f\n@@ -0,0 +1,280000 @@\n'.length,
  );
  assert.ok(diffOf('f', lines, 'x').length > 280_000);
});
