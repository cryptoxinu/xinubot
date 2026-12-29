import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';

const SYNC = 'apps/shared/Packages/XinuSync/Sources/XinuSync';
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

// R-715: words from the wrist or from a notice are never taken for words of the open app. The Mac knows the field that says
// so together with the lock of the app. An app that says it before would be refused, and one that does not say it after
// would be a way round the lock.
test('watch.way: the phone says by which way words came as soon as the Mac knows it', () => {
  const { $defs } = JSON.parse(read('proto/schema/routes.json')) as {
    $defs: Record<string, { enum?: string[] }>;
  };
  const known = $defs['RequestWay'];
  assert.match(read(`${SYNC}/Passing.swift`), /enum OutsideWay: String, Sendable \{ case watch, notice \}/);
  const isOff = /var marksWays = false$/m.test(read(`${SYNC}/Client.swift`));
  assert.equal(isOff, known === undefined, 'Client.marksWays and RequestWay come together');
  if (known) for (const way of ['watch', 'notice']) assert.ok(known.enum?.includes(way), way);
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
