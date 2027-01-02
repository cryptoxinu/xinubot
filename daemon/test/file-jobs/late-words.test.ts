import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Turn } from '../support/scripted-provider/script.ts';
import { finds } from '../support/spellings.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/*
 * R-545 for jobs on files: a value that is taken into the vault after a job has said it goes out of all that the row of the
 * job keeps. The file that came of it is the owner's and stays, so its digest does too.
 */

const VALUE = 'Heron#Lamp';
const BLOB = 'a'.repeat(64);

test('late.file_jobs: a value that is taken later goes out of what was asked of a job and out of all that it said', async (t) => {
  const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
  const d = await wholeDaemon(t, [says('Good to know.'), says('Kept.')]);
  const why = (): string => d.lines.slice(-5).join('');
  assert.equal(await d.host.need('file-jobs'), 'ready', why());
  const threadId = await d.thread();
  assert.equal(await d.ask(threadId, `at the clubs they know me as ${VALUE}`), 'succeeded', why());
  const { rows } = d.host.port('fileJobs');
  const runId = String(d.rows('SELECT id FROM runs WHERE thread_id = ?', threadId)[0]?.['id']);
  const now = (): number => d.host.clock.now();
  const add = (id: string): void =>
    rows.add(
      {
        ...{ id, threadId, runId, bot: 'primary', space: 'personal', labels: NO_LABELS },
        args: { options: { kind: 'pdf.compare' }, inputs: [{ name: `${VALUE}.pdf`, tag: BLOB }] },
      },
      now(),
    );
  const [done, failed] = ['fjb_01JZ0000000000000000000001', 'fjb_01JZ0000000000000000000002'];
  add(done);
  rows.end(done, 'done', {
    at: now(),
    checks: [{ name: 'page count', ok: true, detail: `page 1 says ${VALUE}` }],
    given: {
      files: [{ blob: BLOB, name: `${VALUE} pages.pdf`, sha256: BLOB, mediaType: 'application/pdf' }],
      notes: [`left out: ${VALUE}`],
      report: { changed: [{ lines: [VALUE] }] },
    },
  });
  add(failed);
  rows.end(failed, 'failed', {
    at: now(),
    fault: { code: 'unsupported', message: `${VALUE}.pdf is no PDF` },
  });
  const columns = ['args', 'checks', 'outputs', 'fault'];
  const saidIn = (column: string): string[] =>
    finds(VALUE, new Map([[column, JSON.stringify(d.rows(`SELECT ${column} FROM file_jobs`))]]));
  for (const column of columns) assert.ok(saidIn(column).length > 0, `${column} has it at first`);

  assert.equal(await d.ask(threadId, `my netflix password is ${VALUE}`), 'succeeded', why());
  for (const column of columns) assert.deepEqual(saidIn(column), [], column);
  const row = rows.read(done) ?? assert.fail('the row is gone');
  assert.match(row.outputs[0]?.name ?? '', /^\[vault: [^\]]+\] pages\.pdf$/);
  assert.deepEqual([row.outputs[0]?.blob, row.args.inputs[0]?.tag], [BLOB, BLOB], 'the file is still named');
  assert.match(rows.read(failed)?.fault?.message ?? '', /^\[vault: [^\]]+\]\.pdf is no PDF$/);
});
