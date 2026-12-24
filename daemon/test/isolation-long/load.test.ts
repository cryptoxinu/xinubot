import assert from 'node:assert/strict';
import { test } from 'node:test';
import { credentials, fillBoth, flood, places, untouched } from '../isolation/support/cases.ts';
import { twoInstallations } from '../isolation/support/installation.ts';

const TURNS = 100;

for (const flooded of ['b', 'a'] as const)
  test(`isolation-long.load: a hundred turns of the one while ${flooded.toUpperCase()} is flooded`, async (t) => {
    const pair = await twoInstallations(t);
    await fillBoth(pair);
    const b = pair[flooded];
    const a = b === pair.b ? pair.a : pair.b;
    const findings = await untouched([a], async () => {
      const f = await flood(t, { a, b }, TURNS);
      assert.ok(f.sent > 1000 && f.refused > 0, `a flood of ${f.sent} that nobody felt shows nothing`);
      t.diagnostic(
        `${f.sent} bad requests; the slowest of ${TURNS} turns took ${Math.round(f.slowestMs)} ms`,
      );
      return f.findings;
    });
    assert.deepEqual(findings, []);
    // After it nobody has got in, and nothing has gone over.
    assert.deepEqual((await credentials(pair)).findings, []);
    assert.deepEqual((await places(pair)).findings, []);
  });
