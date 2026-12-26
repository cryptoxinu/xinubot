import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, Labels, Origin } from '@xinu/proto';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { argsFault, modelSchema } from '../../src/tools/schema.ts';
import type { Called } from '../../src/tools/types.ts';
import { below, refusedWith, said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { makePdf, makeWord, para } from '../fixtures/workbooks/docs.ts';
import { type DocumentTools, documentTools } from './support/tools.ts';

const RENT = oneSheet([
  ['Month', 'Rent'],
  ['March', { v: 1200.1, z: '#,##0.00 "€"' }],
  ['April', { v: 1200.2, z: '#,##0.00 "€"' }],
]);
const ALL: JsonObject = { table: 'Data!A1:B3', measures: [{ fn: 'sum', column: 'Rent', as: 'all' }] };
const labelsOf = (x: DocumentTools, w: AtWork): Labels => x.labels.read(w.run.threadId).labels;
/** A run ends after five failures in a row, so what is refused is tried by a run of its own each time. */
const alone = async (x: DocumentTools, tool: string, args: JsonObject): Promise<Called> => {
  const w = await x.p.atWork();
  const c = await x.call(w, tool, args);
  await w.end();
  return c;
};

/** The smallest arguments that pass, for each operation. */
const LEAST: Record<string, JsonObject> = {
  'sheet.describe': { source: { path: 'x' } },
  'sheet.sample': { source: { path: 'x' }, table: 'x' },
  'sheet.query': { source: { path: 'x' }, query: { table: 'x' } },
  'sheet.find': { source: { path: 'x' } },
  'sheet.edit': {
    ...{ source: { path: 'x' }, baseTag: '0'.repeat(64) },
    changes: [{ op: 'set', sheet: 'x', cells: [{ ref: 'A1', value: null }] }],
  },
  'sheet.create': { path: 'x.csv', kind: 'csv', sheets: [{ name: 'x', columns: [{ name: 'x' }], rows: [] }] },
  'sheet.undo': { editId: 'dce_01JZ0000000000000000000000' },
  'doc.read': { source: { path: 'x' } },
  'doc.edit': { source: { path: 'x' }, baseTag: '0'.repeat(64) },
  'doc.create': { path: 'x.pdf', kind: 'pdf' },
  'doc.pdf': { source: { path: 'x' }, to: 'x.pdf' },
};

test('tools: `sheet` and `doc` are those of the contract, are found and not always there, and take nothing else', async (t) => {
  const x = await documentTools(t);
  const { tools: listed } = JSON.parse(
    readFileSync(join(import.meta.dirname, '../../../proto/schema/tools.json'), 'utf8'),
  ) as {
    tools: Record<string, { load: string; labels: string[]; operations: Record<string, object> }>;
  };
  for (const name of ['sheet', 'doc']) {
    const tool = (await x.tools.find(name, {} as never)) ?? assert.fail(name);
    const want = listed[name] ?? assert.fail(name);
    assert.equal(tool.load, want.load);
    assert.deepEqual(Object.keys(tool.operations), Object.keys(want.operations));
    for (const [op, { schema, labels }] of Object.entries(tool.operations)) {
      const least = LEAST[`${name}.${op}`] ?? assert.fail(op);
      assert.equal(argsFault(schema, least), null, op);
      assert.notEqual(argsFault(schema, { ...least, runId: 'x' }), null, op);
      assert.notEqual(argsFault(schema, { ...least, source: { path: 'x', url: 'y' } }), null, op);
      assert.deepEqual([labels], want.labels, op);
    }
    const tokens = toolTokens([modelSchema(tool)]);
    t.diagnostic(`${name}: ${tokens} tokens`);
    // They stand in each request that has them, so whatever is new in a tool first makes its words shorter.
    assert.ok(tokens < (name === 'sheet' ? 1300 : 750), `${name} takes ${tokens} tokens of a prompt`);
  }
});

test('tools: a bot asks for the tables of a workbook and gets its sum from code, small and with its unit', async (t) => {
  const x = await documentTools(t);
  const w = await x.p.atWork();
  await x.placed(w, 'rent.xlsx', RENT);
  // Where it looks first it is told what to take.
  refusedWith(
    await x.call(w, 'files', { op: 'read', path: 'rent.xlsx' }),
    'invalid_argument',
    /the tool sheet/,
  );

  const map = said(await x.call(w, 'sheet', { op: 'describe', source: { path: 'rent.xlsx' } }));
  const [sheet] = map['sheets'] as { tables: { id: string; columns: { name: string; unit?: string }[] }[] }[];
  assert.deepEqual(
    sheet?.tables.map((q) => [q.id, q.columns.map((c) => [c.name, c.unit])]),
    [
      [
        'Data!A1:B3',
        [
          ['Month', undefined],
          ['Rent', 'EUR'],
        ],
      ],
    ],
  );
  const sum = said(await x.call(w, 'sheet', { op: 'query', source: { path: 'rent.xlsx' }, query: ALL }));
  assert.deepEqual([sum['rows'], sum['exact'], sum['units']], [[[{ n: '2400.3' }]], true, { all: 'EUR' }]);
  const some = said(
    await x.call(w, 'sheet', { op: 'sample', source: { path: 'rent.xlsx' }, table: 'Data!A1:B3', count: 1 }),
  );
  assert.equal(some['total'], 2);
  const hit = said(await x.call(w, 'sheet', { op: 'find', source: { path: 'rent.xlsx' }, text: 'april' }));
  assert.equal(hit['total'], 1);

  await x.placed(w, 'letter.docx', makeWord({ body: para('The rent goes up in May.') }));
  const text = await x.call(w, 'doc', { op: 'read', source: { path: 'letter.docx' }, part: 'text' });
  assert.match(below(text), /The rent goes up in May\./);
  assert.equal(said(text)['kind'], 'docx');
  // A picture of a page is no text, and nobody may take it for an empty page.
  await x.placed(w, 'scan.pdf', makePdf([[[50, 800, 'Page one']], []]));
  const scan = said(await x.call(w, 'doc', { op: 'read', source: { path: 'scan.pdf' }, part: 'text' }));
  assert.deepEqual(scan['scanned'], [2]);
});

test('labels: a document brings into the conversation what its file is, also when it cannot be read', async (t) => {
  const x = await documentTools(t);
  x.put('papers/rent.xlsx', RENT);
  x.put('papers/broken.xlsx', 'PK\u0003\u0004 and no more');
  const folder = await x.addFolder(join(x.owner, 'papers'), 'read');
  const reads = async (
    path: (w: AtWork) => Promise<string> | string,
    isError = false,
  ): Promise<Labels & { origin: Origin }> => {
    const w = await x.p.atWork();
    const r = await x.call(w, 'sheet', { op: 'describe', source: { path: await path(w) } });
    assert.equal(r.isError, isError, words(r));
    await w.end();
    return { ...labelsOf(x, w), origin: r.origin };
  };
  // It lies in a folder of the owner and nothing says that it came from outside (R-535).
  const theirs = {
    ...{ spaces: [], private: true, untrusted: true, privateSources: [`folder:${folder}`] },
    ownFiles: true,
  };
  assert.deepEqual(await reads(() => join(x.owner, 'papers/rent.xlsx')), { ...theirs, origin: 'untrusted' });
  assert.deepEqual(await reads(() => join(x.owner, 'papers/broken.xlsx'), true), {
    ...{ ...theirs, origin: 'untrusted' },
  });
  assert.deepEqual(await reads((w) => x.placed(w, 'got.xlsx', RENT)), {
    ...{ ...NO_LABELS, untrusted: true, origin: 'untrusted' },
  });
  const unknown = await reads(async (w) => {
    await x.p.port('workspace').open(w.run.id);
    writeFileSync(x.ws(w, 'who.xlsx'), RENT);
    return 'who.xlsx';
  });
  assert.deepEqual([unknown.private, unknown.untrusted], [true, true]);
  // The owner's own file, by the digest that its message names, taints nothing.
  const mine = await x.known(
    oneSheet([
      ['A', 'B'],
      [1, 2],
      [3, 4],
    ]),
  );
  assert.deepEqual(await reads(() => mine), { ...NO_LABELS, origin: 'owner' });
  const theirMail = await x.known(
    oneSheet([
      ['A', 'B'],
      [5, 6],
      [7, 8],
    ]),
    {
      origin: 'untrusted',
      labels: { ...NO_LABELS, private: true, untrusted: true, privateSources: ['acc_1'] },
    },
  );
  const mailed = await reads(() => theirMail);
  assert.deepEqual([mailed.untrusted, mailed.privateSources], [true, ['acc_1']]);
});

test('labels: a document that came to the Mac from outside is not the own of the owner, also in one of their folders', async (t) => {
  const x = await documentTools(t, {
    quarantined: (paths) => Promise.resolve(paths.some((p) => p.endsWith('/downloaded.xlsx'))),
  });
  for (const name of ['own', 'downloaded']) x.put(`papers/${name}.xlsx`, RENT);
  const folder = await x.addFolder(join(x.owner, 'papers'), 'read');
  const w = await x.p.atWork();
  const describe = async (name: string): Promise<Labels> => {
    const path = join(x.owner, `papers/${name}.xlsx`);
    const r = await x.call(w, 'sheet', { op: 'describe', source: { path } });
    assert.equal(r.isError, false, words(r));
    return labelsOf(x, w);
  };
  assert.equal((await describe('own')).ownFiles, true);
  assert.equal(
    (await describe('downloaded')).ownFiles,
    undefined,
    'one of them is enough for the conversation',
  );
  // The search gives them back without looking at the files again, so it promises nothing.
  assert.deepEqual(
    x.p
      .read((r) => r.prepare('SELECT labels FROM doc_files').all())
      .map((r) => JSON.parse(String(r['labels'])) as Labels),
    Array.from({ length: 2 }, () => ({
      ...{ spaces: [], private: true, untrusted: true, privateSources: [`folder:${folder}`] },
    })),
  );
});

test('labels: a file of another space is not there for a bot', async (t) => {
  const x = await documentTools(t);
  const far = await x.known(RENT, { space: 'personal' });
  const describe = (path: string): Promise<Called> => alone(x, 'sheet', { op: 'describe', source: { path } });
  const refused = await describe(far);
  refusedWith(refused, 'not_found', /no such file/);
  assert.equal(words(refused), words(await describe('f'.repeat(64))), 'as one that nobody has');
  assert.deepEqual(x.runner.jobs, [], 'nothing of it was opened');
  // Once this space has the same bytes too, they are what it knows them as.
  const labels = { ...NO_LABELS, private: true, privateSources: ['acc_1'] };
  assert.equal(await x.known(RENT, { origin: 'agent', labels }), far);
  const here = await describe(far);
  assert.deepEqual([here.isError, here.origin], [false, 'agent'], words(here));
});

test('approval: a file in no folder is read after the yes of the owner, once, and nothing of it is kept', async (t) => {
  const x = await documentTools(t);
  const path = x.put('desk/rent.xlsx', RENT);
  const w = await x.p.atWork();
  const args = { op: 'query', source: { path }, query: ALL };
  const asked = await x.call(w, 'sheet', args);
  assert.deepEqual(x.runner.jobs, [], 'it waits, and nothing was read');
  assert.equal(x.actionOf(asked).state, 'proposed');
  const got = await x.answer(w, asked);
  assert.deepEqual(said(got)['rows'], [[{ n: '2400.3' }]]);
  assert.equal(labelsOf(x, w).private, true);
  assert.deepEqual(
    x.p.read((r) => r.prepare('SELECT id FROM doc_files').all()),
    [],
  );

  const other = await x.p.atWork();
  const again = await x.call(other, 'sheet', args);
  const no = await x.answer(other, again, 'deny');
  assert.equal(no.isError, true);
  assert.equal(x.runner.jobs.length, 1);
});

test('faults: each says what helps, in the words of the contract', async (t) => {
  const x = await documentTools(t);
  const at = (name: string, bytes: Uint8Array | string): string => {
    x.put(`papers/${name}`, bytes);
    return join(x.owner, 'papers', name);
  };
  const old = Buffer.from('d0cf11e0a1b11ae1'.padEnd(2048, '0'), 'hex');
  const paths = {
    broken: at('broken.xlsx', 'PK\u0003\u0004 and no more'),
    old: at('old.xls', old),
    locked: at('locked.xlsx', Buffer.concat([old, Buffer.from('EncryptedPackage', 'utf16le')])),
    word: at('a.docx', makeWord({ body: para('x') })),
    book: at('a.xlsx', RENT),
  };
  await x.addFolder(join(x.owner, 'papers'), 'read');
  const sheet = (path: string, more: JsonObject = { op: 'describe' }) =>
    alone(x, 'sheet', { ...more, source: { path } });
  refusedWith(await sheet(paths.broken), 'invalid_file', /./);
  // What is missing here counts as a wish. What the owner or the other tool can do is none.
  refusedWith(await sheet(paths.old), 'unsupported', /^unsupported \(not_built\): .*\.xlsx/);
  refusedWith(await sheet(paths.locked), 'unsupported', /^unsupported \(needs_you\): .*password/);
  refusedWith(await sheet(paths.word), 'invalid_argument', /`?doc`?/);
  refusedWith(
    await alone(x, 'doc', { op: 'read', source: { path: paths.book } }),
    'invalid_argument',
    /`?sheet`?/,
  );
  refusedWith(await sheet(join(x.owner, 'papers/none.xlsx')), 'not_found', /./);
  refusedWith(
    await sheet(paths.book, { op: 'query', query: { table: 'Data!A1:B3', columns: ['Rnt'] } }),
    'invalid_argument',
    /Rent/,
  );
  refusedWith(
    await alone(x, 'sheet', { op: 'describe', source: { account: 'a', fileId: 'b' } }),
    'unsupported',
    /Google Drive/,
  );
  refusedWith(
    await alone(x, 'sheet', { op: 'describe', source: { path: 'a', account: 'b' } }),
    'invalid_argument',
    /source/,
  );
  x.runner.isOpen = false;
  refusedWith(await sheet(paths.book), 'sandbox_unavailable', /sandbox/);
});

test('answers: 1,000 rows and 60 sheets come in pieces of at most 4,000 and 1,500 tokens, and all of them come', async (t) => {
  const x = await documentTools(t);
  const w = await x.p.atWork();
  const tokens = (c: Called): number => Buffer.byteLength(words(c)) / 3.5;
  const rows = Array.from({ length: 1000 }, (_, i) => [`Customer number ${i}`, i, i * 2.5]);
  await x.placed(w, 'long.xlsx', oneSheet([['Name', 'No', 'Sum'], ...rows]));
  const seen: string[] = [];
  let [after, calls] = [undefined as string | undefined, 0];
  do {
    const query = { table: 'Data!A1:C1001', limit: 200, ...(after === undefined ? {} : { after }) };
    const c = await x.call(w, 'sheet', { op: 'query', source: { path: 'long.xlsx' }, query });
    assert.ok(tokens(c) <= 4000, String(tokens(c)));
    const got = said(c) as unknown as { rows: [string][]; total: number; next?: string };
    assert.equal(got.total, 1000);
    seen.push(...got.rows.map(([name]) => name));
    after = got.next;
  } while (after !== undefined && ++calls < 50);
  assert.deepEqual(
    seen,
    rows.map(([name]) => name),
    'each row once, in the order of the file, to the last one',
  );

  const sheets = Array.from({ length: 60 }, (_, i) => ({
    name: `Month ${i + 1}`,
    rows: [
      ['Day', 'Guests', 'Takings', 'Tips'],
      [1, 2, 3, 4],
      [2, 3, 4, 5],
    ],
  }));
  await x.placed(w, 'many.xlsx', makeBook({ sheets }));
  const names: string[] = [];
  let next: string | undefined;
  do {
    const c = await x.call(w, 'sheet', {
      ...{ op: 'describe', source: { path: 'many.xlsx' } },
      ...(next === undefined ? {} : { after: next }),
    });
    assert.ok(tokens(c) <= 1500, String(tokens(c)));
    const map = said(c) as unknown as { sheets: { name: string }[]; next?: string };
    names.push(...map.sheets.map((s) => s.name));
    next = map.next;
  } while (next !== undefined);
  assert.deepEqual(
    [...new Set(names)],
    sheets.map((s) => s.name),
  );
});
