import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { healthPlace } from '../../src/health-days/purge.ts';
import { tryModule } from '../../src/try/module.ts';
import { voicesModule } from '../../src/voices/module.ts';
import { CANARY, columnsWith, inventory, plant, traces } from '../support/canary.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { filePlaces } from '../support/file-places.ts';
import { crashAt } from '../support/race.ts';
import { enrol, newSigner } from '../support/signer.ts';
import { DEVICE } from '../support/temp-store.ts';

const POINTS = [
  ...['purge_after_record', 'purge_after_ledger', 'purge_after_places', 'purge_before_rows_commit'],
  ...['purge_after_rows', 'purge_after_undo', 'purge_after_history', 'purge_after_compact'],
];
/** The owner names the fact, and ticks every other place that the card shows. */
async function purge(x: MemoryTest, fact: string): Promise<string> {
  const p = x.port('purger');
  const { places } = await p.card([fact], DEVICE);
  assert.ok(places.some((i) => i.ref === 'apple:' + DEVICE));
  const g = await p.gather([fact, ...places.map((i) => i.ref)]);
  assert.deepEqual(g.elsewhere, [], 'nothing is left over');
  return x.tx((t) => p.begin(t, g, false));
}
async function begun(t: TestContext): Promise<{ x: MemoryTest; fact: string }> {
  const x = await memoryStart(t, { extend: filePlaces });
  await x.tell(x.chat(), 'Good morning.');
  // The selected Apple lists are visible only on an enrolled device of the owner.
  x.tx((tx) => enrol(tx, newSigner(DEVICE), { at: x.clock.now() }));
  const fact = plant(x);
  const planted = traces(x.dir.root);
  for (const where of ['xinu.db', 'xinu.db-wal', 'home/', 'blobs/', 'logs/', '/objects/'])
    assert.ok(
      planted.some((f) => f.includes(where)),
      `${where} in ${planted.join()}`,
    );
  return { x, fact };
}

test('purge.inventory: every place that holds content has somebody who purges it', async (t) => {
  // With the modules that bring a place of their own.
  const x = await memoryStart(t, {
    extend(h) {
      filePlaces(h);
      h.extend('purger', (p) => {
        p.place(healthPlace(() => h.store));
      });
    },
    modules: (dir) => [voicesModule(), tryModule({ dir, version: () => '1.0.0' })],
  });
  const known = new Set(x.port('purger').names());
  const { tables, paths } = inventory();
  assert.ok(tables.size > 30 && paths.length > 8);
  const missing = [
    ...[...tables].flatMap(([table, columns]) =>
      columns.map((c) => `${table}.${c}`).filter((name) => !known.has(name)),
    ),
    ...paths.filter((path) => !known.has(path)),
  ];
  assert.deepEqual(missing, []);
});

test('purge.inventory: a canary in every place is gone from every byte, and the chain of the log still checks', async (t) => {
  const { x, fact } = await begun(t);
  const id = await purge(x, fact);
  await x.port('purger').resume();
  assert.deepEqual(columnsWith(x), []);
  assert.deepEqual(traces(x.dir.root), []);
  assert.ok(x.port('auditLog').verify().ok);
  assert.equal(x.count("SELECT count(*) FROM memory_audit WHERE op = 'purge_done' AND target = ?", id), 1);
  assert.equal(x.file('bots/primary/notes/one.md'), '---\nspace: work\n---\nThe office opens at nine.\n');
  assert.ok(!x.f.lines.join('').includes(CANARY));
});

for (const point of POINTS)
  test(`purge.inventory: killed at ${point}, the next start ends it before the daemon listens`, async (t) => {
    const { x, fact } = await begun(t);
    const id = await purge(x, fact);
    await crashAt(
      point,
      () => x.port('purger').resume(),
      () => x.crash(),
    );
    assert.equal(x.count("SELECT count(*) FROM memory_audit WHERE op = 'purge_done' AND target = ?", id), 1);
    assert.deepEqual(traces(x.dir.root), []);
    // It is told once. The item of the vault goes by the vault's own purge, which tells of itself.
    const told = "FROM events WHERE type = 'purge.applied'";
    assert.equal(x.count(`SELECT count(*) ${told} AND payload ->> 'tombstoneId' = ?`, id), 1);
    assert.equal(x.count(`SELECT count(*) ${told}`), 2);
  });
