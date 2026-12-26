import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { atWork, engineStart, rest } from '../support/engine-start.ts';

const HOUR = 3_600_000;

test('lease.line: a tab says its place while it waits, and a pin that is taken off leaves the usual time', async (t) => {
  const x = await engineStart(t);
  const closed: string[] = [];
  x.e.leases.onExpire('tab', (l) => {
    closed.push(l.resource);
    return Promise.resolve();
  });
  const w = await atWork(x);
  const lease = x.e.leases.acquire({ kind: 'tab', runId: w.run.id, resource: 'one', ttlMs: 60_000 });
  const told = (): JsonObject[] => x.events('lease.changed').map((e) => e['lease'] as JsonObject);
  x.e.leases.note(lease.id, { place: 2 });
  x.e.leases.note(lease.id, { place: 2 });
  x.e.leases.note(lease.id, { place: null, resource: 'two' });
  assert.deepEqual(
    told().map((l) => [l['resource'], l['place'] ?? null]),
    [
      ['one', null],
      ['one', 2],
      ['two', null],
    ],
  );
  x.e.leases.pin(lease.id, x.clock.now() + 24 * HOUR);
  await x.clock.advance(120_000);
  assert.deepEqual(closed, []);
  x.e.leases.unpin(lease.id, 120_000);
  assert.deepEqual(
    [told().at(-1)?.['pinned'], told().at(-1)?.['expiresAt']],
    [false, x.clock.now() + 120_000],
  );
  await x.clock.advance(119_000);
  assert.deepEqual(closed, []);
  await x.clock.advance(1000);
  await rest();
  assert.deepEqual(closed, ['two']);

  // Of a run that has ended nothing is left once the pin is off.
  const kept = x.e.leases.acquire({ kind: 'tab', runId: w.run.id, resource: 'kept', ttlMs: 60_000 });
  x.e.leases.pin(kept.id, x.clock.now() + 24 * HOUR);
  await w.end();
  await rest();
  assert.deepEqual(closed, ['two']);
  x.e.leases.unpin(kept.id, 120_000);
  await x.clock.advance(0);
  await rest();
  assert.deepEqual(closed, ['two', 'kept']);
});
