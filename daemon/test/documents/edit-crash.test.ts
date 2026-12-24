import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ownerRoot } from '../support/folders.ts';
import { tempStore } from '../support/temp-store.ts';
import { labOf } from './support/edit-lab.ts';
import { PRICES, digest, isDearer } from './support/edits.ts';

const CHILD = join(import.meta.dirname, 'support/edit-child.ts');

/** A daemon was killed at `point` while it changed a workbook, and another one has opened the same data. */
async function killed(t: TestContext, point: string | null) {
  const s = tempStore(t);
  const file = join(ownerRoot(t), 'prices.xlsx');
  writeFileSync(file, PRICES);
  const [thread, run] = [s.thread(), s.newId('run')];
  s.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at)
         VALUES (?1, ?1, ?2, 'main', 'work', 'owner', 'ask', 1, 'succeeded', '', 'native', 0, 0, 0, 0)`,
      )
      .run([run, thread]),
  );
  s.close();
  const child = spawn(process.execPath, [CHILD, s.dir.root, run, thread, file], {
    ...{ env: point === null ? {} : { XINU_FAULT: `${point}:1` }, stdio: ['ignore', 'ignore', 'inherit'] },
  });
  await once(child, 'exit');
  assert.equal(child.signalCode ?? child.exitCode, point === null ? 0 : 'SIGKILL');
  s.reopen();
  s.blobs.recover();
  const lab = labOf({
    ...{ root: s.dir.root, file, blobs: s.blobs, log: s.log, clock: s.clock },
    store: () => s.store,
  });
  const all = (table: string) => s.store.readTx((r) => r.prepare(`SELECT * FROM ${table}`).all());
  return { s, lab, file, all, bytes: () => readFileSync(file) };
}

test('publish.crash: a kill at each step leaves one whole file, its version and its diff in step', async (t) => {
  const POINTS: [point: string, isWritten: boolean][] = [
    ...[['doc_before_row', false] as const, ['doc_after_row', false] as const],
    ...[['kept_after_row', false] as const, ['file_after_temp', false] as const],
    ...[['file_before_rename', false] as const, ['file_after_rename', true] as const],
    ...[['doc_written', true] as const, ['doc_before_end', true] as const],
  ].map(([p, w]) => [p, w]);
  await Promise.all(
    POINTS.map(([point, isWritten]) =>
      t.test(point, async (t) => {
        const { lab, all, bytes, file } = await killed(t, point);
        if (isWritten) assert.ok(await isDearer(bytes()));
        else assert.deepEqual(bytes(), PRICES);
        // As the daemon does when it starts, in either order.
        await lab.editor.tidy();
        await lab.kept.resume();
        assert.deepEqual(readdirSync(dirname(file)), ['prices.xlsx'], 'nothing is left beside it');
        const [edits, kept] = [all('doc_edits'), all('kept_files')];
        assert.deepEqual(
          [edits.map((r) => r['state']), kept.map((r) => r['state'])],
          isWritten ? [['settled'], ['written']] : [[], []],
        );
        if (!isWritten) return;
        assert.deepEqual(
          [edits[0]?.['before_tag'], edits[0]?.['after_tag'], kept[0]?.['old_blob'], kept[0]?.['new_digest']],
          [digest(PRICES), digest(bytes()), digest(PRICES), digest(bytes())],
        );
        assert.match(String(edits[0]?.['diff']), /"ref":"B2"/);
      }),
    ),
  );
});
