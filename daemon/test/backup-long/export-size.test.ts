import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { ExportPreview } from '@xinu/proto';
import { openExport } from '../../src/export/open.ts';
import { newExportKey } from '../support/export-lab.ts';
import { askExport, fetchExport, madeExport } from '../support/phone-export.ts';
import { tempStore } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import {
  FILES,
  QUIET_MS,
  ROWS,
  WATCH,
  fillYear,
  idler,
  loopsIn,
  mb,
  seconds,
  sizeOf,
} from '../support/year-of-use.ts';

const LONGEST_RUN_MS = 10 * 60_000;
/** No answer waits longer than this for the export. By the time of the thread, so a busy computer changes nothing. */
const LONGEST_WORK_MS = 100;
const LONGEST_PAUSE_MS = 250;
/** The owner looks at a page that is still empty. The phone of the test gives up after the same time. */
const LONGEST_LOOK_MS = 20_000;

/** The other figures are a guide, and stand in the report of the run. */
test('export.large: a year of use in one chat goes along, and the daemon answers meanwhile', async (t) => {
  const s = tempStore(t);
  await fillYear(s, s.thread({ space: 'personal' }));
  t.diagnostic(`database ${mb(statSync(s.dir.database).size)}, ${ROWS} messages, ${FILES} files`);
  t.diagnostic(`files ${mb(sizeOf(s.dir.blobs))}`);
  const d = await wholeDaemon(t, [], { root: s.dir.root, isNew: true });
  const { phone } = d;
  phone.drop();
  const p = await d.asProcess({ NODE_OPTIONS: `--import=${WATCH}` });
  // What the start itself does is over.
  await setTimeout(1000);
  const idle = idler(t);
  const from = p.lines().length;

  let at = performance.now();
  const look = (await phone.call('GET', '/exports/preview?space=personal')) as unknown as ExportPreview;
  const lookMs = performance.now() - at;
  t.diagnostic(`preview ${seconds(lookMs)}, says ${mb(look.size)}`);
  assert.deepEqual([look.messages, look.files], [ROWS, FILES]);
  assert.ok(lookMs < LONGEST_LOOK_MS);

  const own = await newExportKey();
  at = performance.now();
  let slowest = 0;
  const id = await askExport(phone, 'personal', own.recipient);
  const made = await madeExport(phone, id, {
    withinMs: LONGEST_RUN_MS,
    asked: (ms) => (slowest = Math.max(slowest, ms)),
  });
  assert.equal(made.state, 'ready', made.why);
  t.diagnostic(`export ${seconds(performance.now() - at)}, slowest answer ${Math.round(slowest)} ms`);
  t.diagnostic(`the file ${mb(made.size ?? 0)}`);
  assert.ok((made.size ?? 0) < look.size, 'it is not larger than was said');

  const outside = dirname(s.dir.root);
  const [file, folder] = [join(outside, 'saved.tar.age'), join(outside, 'opened')];
  at = performance.now();
  await fetchExport(phone, id, file);
  t.diagnostic(`fetched in ${seconds(performance.now() - at)}`);
  assert.equal(statSync(file).size, made.size);

  // The modules start one after another in the first minute. What that takes is not the export.
  const during = loopsIn(
    p
      .lines()
      .slice(from)
      .filter((_, n, all) => !all[n - 1]?.includes('module.ready')),
  );
  const most = (what: 'longestMs' | 'workMs' | 'rssMb'): number => Math.max(...during.map((l) => l[what]));
  t.diagnostic(`longest pause ${most('longestMs')} ms, longest work in one go ${most('workMs')} ms`);
  t.diagnostic(`memory: ${during[0]?.rssMb} MB before, ${most('rssMb')} MB at the most`);
  const idlest = Math.max(...idle().map((l) => l.longestMs));
  t.diagnostic(`meanwhile a process that does nothing was away for up to ${idlest} ms`);
  assert.ok(most('workMs') < LONGEST_WORK_MS);
  if (idlest < QUIET_MS) assert.ok(most('longestMs') < LONGEST_PAUSE_MS, 'also with its waits for the disk');

  at = performance.now();
  await openExport({ file, key: own.text, folder, mark: () => Promise.resolve() });
  t.diagnostic(`opened in ${seconds(performance.now() - at)}`);
  assert.ok(sizeOf(folder) > sizeOf(s.dir.blobs));
});
