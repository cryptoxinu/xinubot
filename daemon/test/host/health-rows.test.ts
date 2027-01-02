import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HealthAnswer } from '@xinu/proto';
import { until } from '../support/scripted-client.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const SOURCE = join(import.meta.dirname, '../../src');
/** How a part reports how it is: through `HealthReports`, through `Said` of the backup, or with the event itself. */
const REPORTS = [
  /\bhealth\.report\(\s*\w+,\s*(?:'([^']+)'|`([^`]+)`)/g,
  /\b(?:#?said)\.say\(\s*'([^']+)'/g,
  /type: 'health\.changed',\s*payload: \{\s*component: (?:'([^']+)'|`([^`]+)`)/g,
];
/** Every name that is reported anywhere. A part of it that is worked out reads `x`. */
function reported(): string[] {
  const names = globSync('**/*.ts', { cwd: SOURCE }).flatMap((path) => {
    const text = readFileSync(join(SOURCE, path), 'utf8');
    return REPORTS.flatMap((r) => [...text.matchAll(r)].map((m) => m[1] ?? m[2] ?? ''));
  });
  return [...new Set(names.map((name) => name.replace(/\$\{[^}]*\}/g, 'x')))].sort();
}

/** These say themselves how they are now. The test beside each name makes the fault. */
const LIVE = {
  'connection:x': 'needs_you.one_card',
  disk: 'disk.health',
  'host.ready': 'readiness.rows',
  'models/x': 'models.health_rows',
  pairing: 'pairing.health',
  'push.key': 'daemon/test/push/daemon.test.ts',
};

const rowsOf = async (d: WholeDaemon): Promise<HealthAnswer['components']> =>
  ((await d.phone.call('GET', '/health')) as unknown as HealthAnswer).components;

test('health.rows: every component that is ever reported has one row, and it goes when it is well again', async (t) => {
  const d = await wholeDaemon(t, []);
  // The parts outside the core begin one after another in the first minute.
  await d.waited(60_000);
  await until(() => d.host.health().every((m) => m.state !== 'starting'));
  const names = reported();
  for (const name of ['audit', 'home', 'job.x', 'policy', 'purge', 'quota.x', 'vault', 'host_memory'])
    assert.ok(names.includes(name), `the search finds ${name}`);
  const say = (state: string): void =>
    d.store.tx((tx) => {
      for (const component of names) tx.append({ type: 'health.changed', payload: { component, state } });
    });
  say('degraded');
  const rows = await rowsOf(d);
  const count = (name: string): number => rows.filter((r) => r.component === name).length;
  assert.deepEqual(
    names.filter((name) => count(name) === 0),
    Object.keys(LIVE).filter((name) => names.includes(name)),
  );
  assert.deepEqual(
    names.filter((name) => count(name) > 1),
    [],
  );
  assert.ok(rows.some((r) => r.component === 'job.x' && r.state === 'degraded'));
  say('ok');
  const after = await rowsOf(d);
  assert.deepEqual(
    after.filter((r) => names.includes(r.component) && r.state === 'degraded'),
    [],
  );
});

test('health.backup: Xinu Host hears that there is no backup, though it may use a folder for one', async (t) => {
  const d = await wholeDaemon(t, []);
  const { components = [] } = await d.mac.call('daemon.status', {});
  const states = ['backup', 'ledger', 'restore_test', 'restore'].map((name) =>
    components.filter((c) => c.component === name).map((c) => c.state),
  );
  assert.deepEqual(states, [['not_configured'], ['ok'], ['never'], ['none']]);
});

test('health.disk: a full disk is the first row on the phone, and Xinu Host hears of it', async (t) => {
  const d = await wholeDaemon(t, []);
  const row = async () => (await rowsOf(d)).find((r) => r.component === 'disk');
  const atHost = async () =>
    (await d.mac.call('daemon.status', {})).components?.find((c) => c.component === 'disk');
  const now = async (free: number, state: string | undefined): Promise<void> => {
    d.mac.freeDisk = free;
    await d.waited(60_000);
    const end = performance.now() + 15_000;
    while ((await row())?.state !== state) assert.ok(performance.now() < end, `the disk is never ${state}`);
  };
  assert.deepEqual([await row(), await atHost()], [undefined, undefined]);
  await now(4e9, 'degraded');
  await now(1e8, 'critical');
  assert.equal((await rowsOf(d))[0]?.component, 'disk');
  assert.equal((await atHost())?.state, 'critical');
  assert.match((await row())?.detail ?? '', /The disk is full\./);
  await now(1e11, undefined);
  assert.equal(await atHost(), undefined);
});
