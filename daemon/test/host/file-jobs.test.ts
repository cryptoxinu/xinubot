import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calls, pathIn, then } from '../documents/support/talk.ts';
import { Desk } from '../file-jobs/support/desk.ts';
import { textPdf } from '../file-jobs/support/pdfs.ts';
import { says, sent, started } from '../file-jobs/support/whole.ts';
import { until } from '../support/model-lab.ts';

test('file hold: a restart and a low battery let the file go on only after both holds end', async (t) => {
  const desk = new Desk();
  desk.isStuck = true;
  const take = then((all) =>
    calls('file_job', {
      op: 'start',
      inputs: [{ path: pathIn(all) }],
      options: { kind: 'pdf.pages', take: [{ input: 1, pages: '1' }] },
    }),
  );
  const d = await started(t, [take, says('The file is under way.')], { desk, holdMs: 20 });
  const run = await sent(d, 'Take the first page.', [await textPdf(['one', 'two'])], ['pages.pdf']);
  assert.equal(await d.settled(run), 'succeeded');
  await until('the worker starts', () => desk.of('docs.start').length === 1);
  const engine = d.host.port('engine');
  const state = () => d.rows('SELECT state FROM file_jobs')[0]?.['state'];
  await engine.pause('power');
  await until('the worker stops', () => !['running', 'stopping'].includes(String(state())));
  await engine.pause('restart');
  await engine.resume('power');
  assert.equal(state(), 'queued');
  assert.equal(desk.of('docs.start').length, 1);
  desk.isStuck = false;
  await engine.resume('restart');
  await until('the file arrives', () => state() === 'done');
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'file'").length, 1);
});
