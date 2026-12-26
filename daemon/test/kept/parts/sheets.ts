import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { ownerRoot } from '../../support/folders.ts';
import { openFolder } from '../../support/open-folder.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import type { Part, World } from '../part.ts';
import { says, uses } from '../talk.ts';

const [OLD, NEW] = ['Item,Price\nTea,4\nBread,6\n', 'Item,Price\nTea,5\nBread,6\n'];
const DEARER = 'Tea costs 5 from today.';
const tagOf = (text: string): string => sha256Hex(Buffer.from(text));
/** The table of the owner. Where it lies is known only once it is there. */
let table = '';
const does = (op: string, more: JsonObject = {}): Turn => ({
  get events() {
    return uses('sheet', { op, source: { path: table }, ...more }).events;
  },
});

const editsIn = ({ d }: World): Record<string, unknown>[] =>
  d.rows('SELECT kind, before_tag, after_tag, is_altered, state FROM doc_edits WHERE online IS NULL');

/** A table that a bot has changed: it is known what it was before and after, and that a bot did it. */
export const sheets: Part = {
  ...{ name: 'sheets', letter: 'b' },
  talk: {
    [DEARER]: [
      does('describe'),
      does('edit', {
        baseTag: tagOf(OLD),
        changes: [{ op: 'set', sheet: 'Sheet1', cells: [{ ref: 'B2', value: { n: '5' } }] }],
      }),
      says('Tea costs 5 now.'),
    ],
  },
  async put(w) {
    const folder = join(ownerRoot(w.t), 'tables');
    mkdirSync(folder);
    table = join(folder, 'prices.csv');
    writeFileSync(table, OLD);
    await openFolder(w.d, folder);
    await w.ask(await w.thread(), DEARER);
    assert.equal(readFileSync(table, 'utf8'), NEW, w.shown().slice(-600));
    return {};
  },
  tries(w) {
    // The table itself lay outside and is gone, so only what is known of it can be looked at.
    const known = editsIn(w);
    assert.deepEqual(
      known.map((e) => Object.values(e)),
      [['in_place', tagOf(OLD), tagOf(NEW), 1, 'settled']],
      'nobody knows any more what a bot has changed in a table',
    );
    return Promise.resolve();
  },
  returns(w, found, way) {
    if (way === 'back') return sheets.tries(w, found);
    assert.deepEqual(editsIn(w), [], 'a set holds what bots have changed in the files of the owner');
    return Promise.resolve();
  },
};
