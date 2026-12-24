import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sha256 } from '../../src/tools/files/hash.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { ownerRoot } from '../support/folders.ts';
import { openFolder } from '../support/open-folder.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { screen } from '../support/screen.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { calls } from './support/talk.ts';

const OLD = 'Item,Price\nTea,4\nBread,6\n';

/** On a Mac alone: the daemon that is killed is a process with the parser in the real sandbox. */
test(
  'edit.daemon_killed: a daemon that dies after it changed a table finds out, tells of it once and can still undo',
  ON_MAC,
  async (t) => {
    const folder = join(ownerRoot(t), 'papers');
    mkdirSync(folder);
    const path = join(folder, 'prices.csv');
    writeFileSync(path, OLD);
    const d = await wholeDaemon(t, [
      calls('sheet', { op: 'describe', source: { path } }),
      calls('sheet', {
        ...{ op: 'edit', source: { path }, baseTag: sha256(Buffer.from(OLD)) },
        changes: [{ op: 'set', sheet: 'Sheet1', cells: [{ ref: 'B2', value: { n: '5' } }] }],
      }),
      { events: [{ text: 'Tea costs 5 now.' }, { stop: 'end' }] },
    ]);
    assert.equal(await d.host.need('core-tools'), 'ready');
    await openFolder(d, folder);
    const thread = await d.thread();
    const { phone } = d;
    await phone.snapshot();
    const see = screen(phone);

    phone.drop();
    const first = await d.asProcess({ XINU_FAULT: 'doc_written:1' });
    const runId = textAt(await phone.send(thread, 'Tea costs 5 from today.'), 'runId');
    const isOver = see.shows('the end of the run', () => see.states.get(runId) === 'succeeded');
    const end = await Promise.race([first.ended, isOver.catch(() => first.ended)]);
    assert.deepEqual(end, { code: null, signal: 'SIGKILL' }, 'it ended where it was told to');
    assert.equal(readFileSync(path, 'utf8'), 'Item,Price\nTea,5\nBread,6\n');

    phone.drop();
    const second = await d.asProcess();
    await see.shows('the end of the run', () => see.states.get(runId) === 'succeeded');
    await see.shows('what was changed', () => see.cards('notice', 'files_changed').length === 1);
    assert.deepEqual(see.cards('approval'), [], 'nobody was asked');
    await phone.answer(see.cards('notice', 'files_changed')[0]?.id ?? '', { action: 'undo' });
    await see.shows('how the undo went', () => see.cards('notice', 'files_put_back').length === 1);
    assert.equal(readFileSync(path, 'utf8'), OLD);
    assert.deepEqual(readdirSync(folder), ['prices.csv']);

    await second.helper.call('daemon.shutdown', {});
    await second.ended;
    assert.deepEqual(
      d.rows("SELECT state FROM actions WHERE tool = 'sheet'").map((a) => a['state']),
      ['confirmed'],
      'it was not done twice',
    );
    assert.equal(d.rows('SELECT id FROM doc_edits').length, 1);
    d.script.check();
  },
);
