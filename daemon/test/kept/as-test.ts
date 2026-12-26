import type { TestContext } from 'node:test';

/** The world of the parts is one of the tests, and all it asks of a test is to be told of its end. */
export async function asTest(does: (t: TestContext) => Promise<void>): Promise<void> {
  const ends: (() => unknown)[] = [];
  const t = { after: (fn: () => unknown) => void ends.push(fn) } as unknown as TestContext;
  try {
    await does(t);
  } finally {
    for (const end of ends) await end();
  }
}
