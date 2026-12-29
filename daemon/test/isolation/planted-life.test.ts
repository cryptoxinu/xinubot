import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import { type Findings, clash, fillBoth, lifeOfOne, untouched, updateOfOne } from './support/cases.ts';
import { type Pair, begin, twoInstallations } from './support/installation.ts';
import { findsAll, has } from './support/planted.ts';
import type { PlantName } from './support/plants.ts';

const led = async (_: TestContext, pair: Pair, plant: PlantName): Promise<Findings> => {
  await pair.b.stop();
  return clash(pair, { plant });
};

findsAll(
  'how a daemon comes and goes',
  [
    {
      plant: 'no_lock',
      what: 'data that two programs may open',
      run: led,
      finds: [/^the data of A: it went past the lock/, /^the data of A: did not say writer_taken/],
    },
    {
      plant: 'no_port_check',
      what: 'a start that makes its folders before it looks for its port',
      run: led,
      finds: [/^the port of A: it made its folders/],
    },
    {
      plant: 'one_fate',
      what: 'a daemon that goes when another one goes',
      run: (_, pair, plant) => lifeOfOne(pair, { plant }),
      finds: [/^A has ended after B came back/],
    },
    {
      plant: 'tidies_other',
      what: 'a start that tidies up in the data of another',
      run: async (_, pair, plant) => {
        await fillBoth(pair);
        return untouched([pair.a], () => lifeOfOne(pair, { plant }));
      },
      finds: [/^the fixed query of A has changed/],
    },
    {
      plant: 'forgets',
      what: 'a daemon that does not come back with what it had',
      run: async (_, pair, plant) => {
        await fillBoth(pair);
        return lifeOfOne(pair, { plant });
      },
      finds: [/^the fixed query of B has changed over its restarts/],
    },
  ],
  [
    [
      'one lock for the whole Mac',
      async (t) => {
        const { a, b } = await twoInstallations(t, { idle: true });
        await begin(a, { plant: 'one_lock' });
        await assert.rejects(begin(b, { plant: 'one_lock' }), /B ended with 75.*writer_taken/s);
      },
    ],
    [
      'two daemons that run from one folder of releases',
      async (t) => {
        const releases = mkdtempSync(join(tmpdir(), 'xinu-releases-'));
        t.after(() => rmSync(releases, { recursive: true, force: true }));
        await buildBundles({ kind: 'development', outDir: join(releases, 'built') });
        const findings = await updateOfOne(await twoInstallations(t), releases, { shared: true });
        has(findings, [/^A has the schema \d+ of B's build/]);
      },
    ],
  ],
);
