import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillBoth, flood, untouched } from './support/cases.ts';
import { twoInstallations } from './support/installation.ts';

test('isolation.hermetic, flood: one is flooded, and the other loses nothing and refuses nobody', async (t) => {
  const pair = await twoInstallations(t);
  await fillBoth(pair);
  const findings = await untouched([pair.a], async () => {
    const f = await flood(t, pair, 10);
    assert.ok(f.sent > 100 && f.refused > 0, `a flood of ${f.sent} that B did not feel shows nothing`);
    // How long it took says more about the Mac than about the daemon, so it is told and not judged.
    t.diagnostic(
      `${f.sent} bad requests to B; the slowest of 10 turns of A took ${Math.round(f.slowestMs)} ms`,
    );
    return f.findings;
  });
  assert.deepEqual(findings, []);
});
