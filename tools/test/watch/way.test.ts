import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';

const SYNC = 'apps/shared/Packages/XinuSync/Sources/XinuSync';
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

// R-715: the phone and Mac use the same names for words from the wrist and a notice.
test('watch.way: the phone marks outside messages with a way known to the Mac', () => {
  const { $defs } = JSON.parse(read('proto/schema/routes.json')) as {
    $defs: Record<string, { enum?: string[] }>;
  };
  const known = $defs['RequestWay'];
  assert.ok(known);
  const outside = /enum OutsideWay: String, Sendable \{ case ([^}]+) \}/.exec(read(`${SYNC}/Passing.swift`));
  const ways = outside?.[1]?.split(', ');
  assert.deepEqual(ways, ['watch', 'notice']);
  for (const way of ways ?? []) assert.ok(known.enum?.includes(way), way);
});

test('watch.no_key: the app for the Watch has no way to the Mac, no key and no approval', () => {
  const words = read('apps/shared/Packages/XinuWrist/Sources/XinuWrist/WristWords.swift');
  const asks = /enum WristAsk:[^{]*\{([^}]*)\}/.exec(words)?.[1] ?? '';
  assert.deepEqual(
    [...asks.matchAll(/case (\w+)/g)].map((m) => m[1]),
    ['book', 'talk', 'say'],
  );
  assert.match(
    read('apps/ios/watch.yml'),
    /sources: \[Watch\]\n {4}dependencies:\n {6}- package: XinuWrist\n {4}settings:/,
  );
  assert.match(read('apps/ios/Watch/ApprovalLook.swift'), /Answer this on your iPhone/);
});
