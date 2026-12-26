import assert from 'node:assert/strict';
import { test } from 'node:test';
import { behind, isOlder, versionBehind } from '../../src/browser/version-age.ts';
import { FakeClock } from '../support/fake-clock.ts';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const release = (version: string, day: string, fraction = 1) => ({
  ...{ name: `chrome/platforms/mac_arm64/channels/stable/versions/${version}`, version, fraction },
  serving: { startTime: `${day}T10:00:00Z` },
});
const answer = JSON.stringify({
  releases: [
    release('160.0.8200.10', '2026-12-20'),
    release('159.0.8154.113', '2026-12-08'),
    release('159.0.8154.90', '2026-11-28', 0.1),
    release('159.0.8154.9', '2026-11-20'),
  ],
});

test('a browser is old when something newer has been there for everybody for two weeks', () => {
  assert.equal(behind('158.0.8000.1', answer, NOW), '159.0.8154.113');
  assert.equal(behind('159.0.8154.113', answer, NOW), null);
  assert.equal(behind('159.0.8154.20', answer, Date.parse('2026-12-21T00:00:00Z')), null);
  assert.equal(behind('158.0.8000.1', '{}', NOW), null);
  assert.ok(isOlder('159.0.8154.9', '159.0.8154.90') && !isOlder('160.0.0.0', '159.9.9.9'));
});

test('nothing is claimed when nobody answers', async () => {
  const p = { clock: new FakeClock(NOW), signal: new AbortController().signal };
  const got = (status: number, body: string) => ({
    ask: () => Promise.resolve({ status, body: Buffer.from(body) } as never),
  });
  assert.equal(await versionBehind({ ...p, http: got(200, answer) }, '158.0.8000.1'), '159.0.8154.113');
  assert.equal(await versionBehind({ ...p, http: got(500, answer) }, '158.0.8000.1'), null);
  assert.equal(await versionBehind({ ...p, http: got(200, 'not json') }, '158.0.8000.1'), null);
});
