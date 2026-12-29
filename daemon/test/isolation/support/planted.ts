import assert from 'node:assert/strict';
import { availableParallelism } from 'node:os';
import { type TestContext, test } from 'node:test';
import { type Findings, fillBoth, places, talkBoth } from './cases.ts';
import { type Pair, twoInstallations } from './installation.ts';
import type { PlantName } from './plants.ts';

/**
 * Whether the suite can fail. Each row plants one fault in both daemons, runs the case that is there for it, and names
 * what the case has to say. A case without a row in one of the files `planted-*.test.ts` has not been shown to find
 * anything. They are three so that none comes near the limit of a file.
 */
export interface Fault {
  plant: PlantName;
  what: string;
  run: (t: TestContext, pair: Pair, plant: PlantName) => Promise<Findings>;
  /** Each of them is among the findings. */
  finds: readonly RegExp[];
}
/** One that needs more than a planted fault. */
export type Own = readonly [what: string, run: (t: TestContext) => Promise<void>];

export const has = (findings: Findings, wanted: readonly RegExp[]): void => {
  for (const w of wanted)
    assert.ok(
      findings.some((f) => w.test(f)),
      `nothing says ${String(w)}, only: ${findings.slice(0, 20).join('\n') || 'nothing at all'}`,
    );
};
export const swept = async (_: TestContext, pair: Pair): Promise<Findings> => {
  await fillBoth(pair);
  await talkBoth(pair, 1);
  return (await places(pair)).findings;
};

/**
 * Each case has two daemons of its own. A hosted Mac has three processors, and with more cases at a time there no daemon
 * is up within its minute.
 */
const AT_ONCE = availableParallelism() > 3 ? 3 : 1;

export const findsAll = (about: string, faults: readonly Fault[], others: readonly Own[] = []): void =>
  void test(
    `isolation.planted, ${about}: each case finds the fault that it is there for`,
    { concurrency: AT_ONCE },
    async (t) => {
      await Promise.all([
        ...faults.map(({ plant, what, run, finds }) =>
          t.test(what, async (t) => {
            has(await run(t, await twoInstallations(t, { plant, hosted: true }), plant), finds);
          }),
        ),
        ...others.map(([what, run]) => t.test(what, run)),
      ]);
    },
  );
