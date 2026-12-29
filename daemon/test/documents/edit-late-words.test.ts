import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { documentsModule } from '../../src/documents/module.ts';
import { inventory } from '../support/canary.ts';
import { finds } from '../support/spellings.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { PlainRunner } from './support/runner.ts';
import { calls, seen, then, watch } from './support/talk.ts';

/*
 * R-545 for documents: a value that is taken into the vault after a bot has written it into a file goes out of what the
 * daemon keeps of the change. The file itself is the owner's and stays as it is.
 */

const VALUE = 'Heron#Lamp';
const GONE = /\[vault: [^\]]+\]/;
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const create = (path: string): Turn =>
  calls('sheet', {
    ...{ op: 'create', path, kind: 'xlsx' },
    sheets: [{ name: 'Clubs', columns: [{ name: 'Known as', type: 'text' }], rows: [['Crow']] }],
  });
/** Changes the file that was made or changed last. */
const edit = (path: string, ref: string, value: string): Turn =>
  then((all) => {
    const baseTag = [...all.matchAll(/"tag":"([0-9a-f]{64})"/g)].at(-1)?.[1] ?? assert.fail(all.slice(-500));
    const changes: JsonObject[] = [{ op: 'set', sheet: 'Clubs', cells: [{ ref, value }] }];
    return calls('sheet', { op: 'edit', source: { path }, baseTag, changes });
  });
const rowsOf = (d: WholeDaemon, table: 'doc_edits' | 'doc_files'): string =>
  JSON.stringify(d.rows(`SELECT * FROM ${table}`));

test('late.documents: a value that is taken later goes out of the lines of an edit, and Undo says the stand-in', async (t) => {
  const [club, named] = ['clubs.xlsx', `${VALUE}.xlsx`];
  const d = await wholeDaemon(
    t,
    [
      create(club),
      edit(club, 'A2', VALUE),
      create(named),
      calls('sheet', { op: 'describe', source: { path: named } }),
      says('Done.'),
      says('Kept.'),
      then(() => {
        const [row] = d.rows("SELECT id FROM doc_edits WHERE kind = 'in_place'");
        return calls('sheet', { op: 'undo', editId: String(row?.['id']) });
      }),
      says('It is as it was.'),
    ],
    {
      swap: (m, folder) =>
        m.name === 'documents'
          ? documentsModule({
              ...{ folder, workbooksChecked: true },
              ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}),
            })
          : m,
    },
  );
  watch(d.script);
  const threadId = await d.thread();
  const why = (): string => d.lines.slice(-5).join('');
  assert.equal(await d.ask(threadId, `at the clubs they know me as ${VALUE}`), 'succeeded', why());
  for (const table of ['doc_edits', 'doc_files'] as const)
    assert.ok(finds(VALUE, new Map([[table, rowsOf(d, table)]])).length > 0, `${table} has it at first`);
  const other = 'dfl_01JZ0000000000000000000009';
  d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO doc_files (id, space, kind, place, name, tag, labels, created_at) VALUES (?, 'personal', 'xlsx', ?, ?, ?, ?, 1)`,
      )
      .run([other, `blob:${'a'.repeat(64)}`, named, 'a'.repeat(64), JSON.stringify(NO_LABELS)]),
  );

  assert.equal(await d.ask(threadId, `my netflix password is ${VALUE}`), 'succeeded', why());
  for (const table of ['doc_edits', 'doc_files'] as const)
    assert.deepEqual(finds(VALUE, new Map([[table, rowsOf(d, table)]])), [], table);
  const [line] = d.rows("SELECT diff FROM doc_edits WHERE kind = 'in_place'");
  assert.match(String(line?.['diff']), GONE);
  const [sent] = d.rows('SELECT name FROM doc_files WHERE id = ?', other);
  assert.match(
    String(sent?.['name']),
    /^\[vault: [^\]]+\]\.xlsx$/,
    'a file that came with a message is kept',
  );

  const before = seen().length;
  assert.equal(await d.ask(threadId, 'put the clubs back as they were'), 'succeeded', why());
  const answer = seen().slice(before);
  assert.match(answer, /"before":"\[vault: [^"]+\]","after":"Crow"/);
  assert.equal(answer.includes(VALUE), false);
  assert.deepEqual(finds(VALUE, new Map([['doc_edits', rowsOf(d, 'doc_edits')]])), []);
  d.script.check();
});

test('late.documents: every text that the documents keep of a conversation is known to the vault', () => {
  const own = [...inventory().tables].filter(([table]) => table.startsWith('doc_'));
  // A new one goes into `TEXTS` of `vault/space-scan.ts` and into `Rows` of `vault/withdraw-rows.ts`. `earlier` names the
  // bytes of a file, which stay as the file itself does.
  assert.deepEqual(own.sort(), [
    ['doc_edits', ['path', 'diff', 'earlier', 'online']],
    ['doc_files', ['place', 'name']],
    ['doc_versions', ['tree', 'fields', 'findings']],
  ]);
});
