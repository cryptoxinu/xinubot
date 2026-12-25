import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { blockOf } from '../../../daemon/src/memory/retrieve/block.ts';
import type { RecallItem } from '../../../daemon/src/memory/types.ts';
import { NO_LABELS } from '../../../daemon/test/support/temp-store.ts';
import { buildBundles } from '../../../tools/src/build.ts';
import { BuiltApp } from '../../memory/built-app.ts';
import { questions } from '../../memory/lab.ts';
import { holdsWithin, recalledIn } from '../../memory/recalled.ts';

const item = (i: Partial<RecallItem>): RecallItem =>
  ({
    ...{ ref: 'fct_1', kind: 'fact', subject: 'Theo', predicate: 'school', value: 'Northgate' },
    ...{ validFrom: 0, origin: 'owner', sourceId: 'msg_1', labels: NO_LABELS },
    ...i,
  }) as RecallItem;

test('built-app: what a model is given to read is read back as the daemon wrote it', () => {
  const block = blockOf([item({ value: 'a "quoted" | value <b>' }), item({ reason: 'it is near' })], 'UTC');
  const items = recalledIn(`The question.\n${block}\nThe end.`);
  assert.deepEqual(items, ['a "quoted" | value <b>', 'Northgate it is near']);
  assert.ok(holdsWithin(items, 'northgate', 2));
  assert.ok(!holdsWithin(items, 'northgate', 1), 'only the first so many count');
  assert.deepEqual(recalledIn('No block at all.'), []);
});

test('built-app: a release without its embedder finds by words, and Health says so', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'xb-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  await buildBundles({ kind: 'release', outDir: folder });
  const x = await BuiltApp.make(t);
  await x.start({ runtime: process.execPath, folder });
  const asked = await x.all(questions().recall.filter((q) => ['w01', 'p01'].includes(q.of)));
  assert.equal(asked.length, 2);
  for (const a of asked) assert.ok(holdsWithin(a.items, a.value, 10), `${a.ask}: ${a.items.join(' / ')}`);
  assert.match((await x.embedderHealth()) ?? '', /by words alone/);
  // The daemon keeps its store to itself, and the rows are counted while it runs.
  assert.ok((x.withoutVector() ?? 0) > 50, `${x.withoutVector()} rows without a vector`);
  await x.stop();
});
