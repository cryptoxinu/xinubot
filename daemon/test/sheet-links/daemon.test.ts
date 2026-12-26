import assert from 'node:assert/strict';
import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { jobs } from '../../src/engine/registry.ts';
import { calls } from '../documents/support/talk.ts';
import { ownerRoot } from '../support/folders.ts';
import { openFolder } from '../support/open-folder.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type Row, trackerDay } from '../trackers/support/day.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const HEADER = 'Company,Contact,Stage,Next step';
const LINES = Array.from({ length: 40 }, (_, i) => `Firm ${i + 1},Person ${i + 1},lead,Call`);
const sheet = (changes: Record<number, string>): string =>
  [HEADER, ...LINES.map((line, i) => changes[i + 1] ?? line), ''].join('\n');

test('daemon.sheet_link: a list is filled, followed, stepped and taken back, and the model is asked for the words alone', async (t) => {
  const folder = join(ownerRoot(t), 'lists');
  mkdirSync(folder);
  const file = join(folder, 'pipeline.csv');
  let written = Date.now() - 3_600_000;
  const writes = (text: string): void => {
    writeFileSync(file, text);
    // Each version is a minute younger than the one before, and none was written this moment.
    written += 60_000;
    utimesSync(file, new Date(written), new Date(written));
  };
  writes(sheet({}));
  const d = await trackerDay(t, [
    calls('tracker', { op: 'fill', collection: 'pipeline', source: file }),
    says('They are in.'),
    calls('tracker', { op: 'link', collection: 'pipeline' }),
    says('It follows the sheet now.'),
  ]);
  assert.equal(await d.host.need('sheet-links'), 'ready');
  d.tracker('pipeline');
  await openFolder(d, folder);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Put my list into the pipeline.'), 'succeeded');
  assert.equal(d.told()['written'], 40, JSON.stringify(d.told()));
  assert.equal(await d.ask(thread, 'Keep it in step with the sheet.'), 'succeeded');
  assert.equal(d.told()['says'], 'Pipeline now follows pipeline.csv. The sheet wins.');
  d.script.check();
  const asked = d.script.seen.length;

  const look = async (): Promise<void> => {
    await (jobs.get('sheet-links.look') ?? assert.fail('nobody looks')).fn();
  };
  const rows = async (): Promise<Map<string, Row>> => {
    const all = new Map<string, Row>();
    for (const r of (await d.page('pipeline')).rows) all.set(r.data['firm'] as string, r);
    return all;
  };
  await look();
  assert.equal((await rows()).size, 40);
  const before = statSync(file).mtimeMs;
  writes(
    sheet({
      3: 'Firm 3,Person 3,meeting,Call',
      7: 'Firm 7,Person 7,lead,Send the deck',
      // A new name is one line gone and one new.
      9: 'Firm Nine,Person 9,lead,Call',
    }),
  );
  assert.ok(statSync(file).mtimeMs > before);
  await look();
  const stepped = await rows();
  assert.deepEqual(
    [stepped.get('Firm 3')?.data['stage'], stepped.get('Firm 7')?.data['next_step']],
    ['meeting', 'Send the deck'],
    d.lines.slice(-5).join(''),
  );
  assert.deepEqual([stepped.has('Firm 9'), stepped.has('Firm Nine'), stepped.size], [false, true, 40]);
  // Nothing was replaced that somebody had changed, so nothing is said.
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE json_extract(body, '$.code') = 'sheet_step'"), []);

  const third = stepped.get('Firm 3') ?? assert.fail();
  const { revisions } = (await d.phone.call('GET', `/records/${third.id}/history`)) as unknown as {
    revisions: { by: string; together?: number; evidence: { says: string }[] }[];
  };
  assert.deepEqual([revisions[0]?.by, revisions[0]?.together], ['Your sheet', 4]);
  assert.match(revisions[0]?.evidence[0]?.says ?? '', /row 4$/);
  const undone = await d.phone.change('POST', `/records/${third.id}/undo`, { rev: third.rev, all: true });
  assert.deepEqual(undone, { id: third.id, rev: third.rev + 1, change: 'changed' } satisfies JsonObject);
  const back = await rows();
  assert.deepEqual(
    [back.get('Firm 3')?.data['stage'], back.get('Firm 7')?.data['next_step'], back.has('Firm 9'), back.size],
    ['lead', 'Call', true, 40],
  );
  await look();
  assert.deepEqual(await rows(), back, 'the same file is not taken again');
  assert.equal(d.script.seen.length, asked, 'no request for any of it');
  assert.doesNotMatch(
    d.lines.join(''),
    /Firm 3|Send the deck|pipeline\.csv/,
    'the log holds no value and no name',
  );

  // The real program goes on from what this one knew.
  const child = await d.asProcess();
  assert.deepEqual(await rows(), back);
  child.child.kill('SIGTERM');
  assert.equal((await child.ended).code, 0);
  const [link] = d.rows('SELECT state, why, next FROM sheet_links');
  assert.deepEqual({ ...link }, { state: 'held', why: 'undone', next: 'step' });
});
