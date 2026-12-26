import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '@xinu/proto/signing';
import { sends } from '../../documents/support/talk.ts';
import { oneSheet } from '../../fixtures/workbooks/book.ts';
import { ownerRoot } from '../../support/folders.ts';
import { until } from '../../support/model-lab.ts';
import { openFolder } from '../../support/open-folder.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import type { Part } from '../part.ts';
import { says, uses } from '../talk.ts';

const ORDERS = oneSheet([
  ['Region', 'Sum'],
  ['North', 1200],
  ['South', 75],
]);
const OLD = 'Paint the fence.\n';
const EDITS = 'Add the gate to my plan.';
/** Longer than a model is shown, so the talk keeps the whole beside it. The middle is what it has not seen. */
const NOTES = Array.from({ length: 2000 }, (_, i) => `note ${i} on the board`);
export const BOARD = NOTES.join('\n');
const MIDDLE = 1000;
const LOOKS = 'Read me the board, please.';
const MORE = 'And what stands in the middle of it?';
/** Where the plan lies is known only when its folder is there. */
let writes: Turn = says('There is no plan yet.');

/** A workbook that came with a message, a document of the owner that a bot has changed, and a long text of a tool. */
export const files: Part = {
  ...{ name: 'files', letter: 'b' },
  talk: {
    [EDITS]: [
      {
        get events() {
          return writes.events;
        },
      },
      says('It is in.'),
    ],
    [LOOKS]: [uses('post', { op: 'board' }), says('It is long.')],
    [MORE]: [
      uses('files', { op: 'read', path: sha256Hex(Buffer.from(BOARD)), offset: MIDDLE, limit: 3 }),
      says('A few notes.'),
    ],
  },
  async put(w) {
    const { d, t } = w;
    const thread = await w.thread();
    const run = await sends(d.phone, thread, 'Keep these orders, please.', 'orders.xlsx', ORDERS);
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    const isRead = (): boolean =>
      d.rows('SELECT 1 FROM doc_files WHERE indexed_tag IS NOT NULL').length === 1;
    await until('its entries', isRead);

    // The folder of the owner lies outside, so it is not kept: a later build knows it and finds it gone.
    const folder = join(ownerRoot(t), 'papers');
    mkdirSync(folder);
    const path = join(folder, 'plan.md');
    writeFileSync(path, OLD);
    await openFolder(d, folder);
    const change = {
      ...{ op: 'write', path, content: `${OLD}Paint the gate.\n` },
      expectedSha256: sha256Hex(Buffer.from(OLD)),
    };
    writes = uses('files_write', change);
    await w.ask(await w.thread(), EDITS);
    assert.match(readFileSync(path, 'utf8'), /gate/);
    const board = await w.thread();
    await w.ask(board, LOOKS);
    return { blob: sha256Hex(ORDERS), board };
  },
  async tries(w, { blob, board }) {
    const { d } = w;
    const answer = await d.phone.raw('GET', `/blobs/${blob as string}`);
    assert.ok(answer.bytes.equals(ORDERS), 'a file of the owner is another one');
    const [file] = d.rows("SELECT id FROM doc_files WHERE kind = 'xlsx'");
    assert.ok(d.host.port('indexer').has(String(file?.['id'])), 'nobody finds what is in it');
    const [kept] = d.rows("SELECT count(*) AS n FROM kept_files WHERE path LIKE '%/plan.md'");
    assert.equal(kept?.['n'], 1, 'the earlier version of a document is gone');
    const { folders } = await d.phone.call('GET', '/policy');
    assert.match(JSON.stringify(folders), /papers/, 'the folder is not listed');
    await w.ask(board as string, MORE);
    assert.ok(
      w.shown().includes(NOTES[MIDDLE] ?? ''),
      'a talk does not find the whole of a long text any more',
    );
  },
};
