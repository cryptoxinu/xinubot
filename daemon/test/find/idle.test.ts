import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { type TestContext, test } from 'node:test';
import { findStart } from '../support/find-start.ts';

const HOUR = 60 * 60_000;
type Fn = (...a: unknown[]) => unknown;

/** Notes each call of these functions that the search for files makes itself. */
function spied(t: TestContext, all: [name: string, on: Record<string, Fn>, keys: string[]][]): string[] {
  const seen: string[] = [];
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 60;
  const back: (() => void)[] = [];
  for (const [name, on, keys] of all)
    for (const key of keys) {
      const own = Object.hasOwn(on, key);
      const real = on[key] ?? assert.fail(`${name} has no ${key}`);
      on[key] = function (this: unknown, ...a: unknown[]) {
        if (/\/src\/(?:find|tools\/find-file)\//.test(new Error('here').stack ?? ''))
          seen.push(`${name}.${key}`);
        return real.apply(this, a);
      };
      back.push(() => {
        if (own) on[key] = real;
        else Reflect.deleteProperty(on, key);
      });
    }
  syncBuiltinESMExports();
  t.after(() => {
    for (const undo of back) undo();
    Error.stackTraceLimit = limit;
    syncBuiltinESMExports();
  });
  return seen;
}

test('find.idle: a day without a request asks nothing, opens nothing, sets no timer and writes no row', async (t) => {
  const f = await findStart(t);
  const disk = ['open', 'openSync', 'readdir', 'readdirSync', 'lstatSync', 'createReadStream', 'watch'];
  const seen = spied(t, [
    ['clock', f.x.clock as unknown as Record<string, Fn>, ['setTimer']],
    ['fs', fs as unknown as Record<string, Fn>, disk],
    ['promises', fs.promises as unknown as Record<string, Fn>, ['open', 'lstat', 'readdir', 'readFile']],
    ['store', f.x.store as unknown as Record<string, Fn>, ['tx', 'readTx']],
  ]);
  f.place.put('a', 'Lease flat.pdf');
  // One search first: a spy that sees nothing then would see nothing in a day either.
  await f.finds(await f.chat(), ['lease']);
  for (const kind of ['clock.setTimer', 'store.tx', 'store.readTx']) assert.ok(seen.includes(kind), kind);
  const rows = (): unknown =>
    f.x.store.readTx((r) => r.prepare('SELECT * FROM find_picks ORDER BY id').all());
  const [before, calls] = [rows(), f.place.calls.length];
  seen.length = 0;
  for (let hour = 0; hour < 24; hour += 1) await f.x.wait(HOUR);
  assert.deepEqual(seen, []);
  assert.deepEqual(rows(), before);
  assert.equal(f.place.calls.length, calls);
});
