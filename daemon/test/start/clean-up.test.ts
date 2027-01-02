import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { startDaemon } from '../support/daemon-process.ts';
import { fakeModule, fakeStart } from '../support/fake-start.ts';
import { program } from '../support/program.ts';
import { tempRoot } from '../support/temp-store.ts';

/** A test of its own inside this one, whose end is called here, as Node does it: in the order of the calls. */
function inner(): { t: TestContext; end: () => Promise<void> } {
  const hooks: (() => unknown)[] = [];
  const t = { after: (fn: () => unknown) => void hooks.push(fn) } as unknown as TestContext;
  return {
    t,
    async end() {
      const failed: unknown[] = [];
      for (const hook of hooks) {
        try {
          await hook();
        } catch (e) {
          failed.push(e);
        }
      }
      assert.deepEqual(failed, []);
    },
  };
}

test('clean_up.stop: what a daemon writes while it stops does not bring its folder back', async () => {
  const { t, end } = inner();
  const f = fakeStart(t);
  let stopped = false;
  await f.start([
    fakeModule('late', {
      async stop() {
        await new Promise((resolve) => setImmediate(resolve));
        mkdirSync(join(f.dir.root, 'workspaces', 'late'), { recursive: true });
        stopped = true;
      },
    }),
  ]);
  await end();
  assert.ok(stopped);
  assert.ok(!existsSync(dirname(f.dir.root)));
});

const STARTS = [
  ['program', (t: TestContext, root: string, main: string) => program(t, root, 0, { main })],
  ['startDaemon', (t: TestContext, root: string, main: string) => startDaemon(t, { data: root, main })],
] as const;
for (const [name, begin] of STARTS) {
  test(`clean_up.kill: a program that ${name} started is gone before its folder is`, async (outer) => {
    const main = join(dirname(tempRoot(outer)), 'busy.mjs');
    // It makes its folder again and again, until it is killed.
    writeFileSync(
      main,
      `import { mkdirSync } from 'node:fs';
      const root = process.argv[process.argv.indexOf('--data') + 1];
      for (let n = 0; ; n++) mkdirSync(root + '/' + (n % 50), { recursive: true });`,
    );
    const { t, end } = inner();
    const root = tempRoot(t);
    const p = await begin(t, root, main);
    while (!existsSync(root)) await new Promise((resolve) => setImmediate(resolve));
    await end();
    await p.ended;
    assert.ok(!existsSync(dirname(root)));
  });
}
