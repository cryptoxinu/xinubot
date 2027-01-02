import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { Change } from '../../src/documents/work.ts';
import { Quoted } from '../../src/errors.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import type { Called } from '../../src/tools/types.ts';
import { below, refusedWith, said, words } from '../support/core-tools.ts';
import { oneSheet } from '../fixtures/workbooks/book.ts';
import { makePdf, makeWord, para, run as text } from '../fixtures/workbooks/docs.ts';
import { DEARER, PRICES, digest, editTools, isDearer, made } from './support/edits.ts';
import { asks, placeOf } from './support/hands.ts';
import { certificate, partsOf, signedBy, textOf } from './support/signed-office.ts';
import { officeForm, signer } from './support/signed.ts';
import { readFile } from './support/books.ts';
import { madeFile, madeForm } from './support/made.ts';

test('edit.workspace: a file of the run changes in its place and goes back, one that came with a message stays', async (t) => {
  const x = await editTools(t);
  const w = await x.p.atWork();
  await x.placed(w, 'prices.xlsx', PRICES, { origin: 'agent' });
  const answer = made(await x.edit(w, 'prices.xlsx'));
  assert.deepEqual([answer['state'], answer['path']], ['done', 'prices.xlsx']);
  assert.ok(await isDearer(readFileSync(x.ws(w, 'prices.xlsx'))));
  const back = made(await x.call(w, 'sheet', { op: 'undo', editId: answer['editId'] ?? '' }));
  assert.equal(back['state'], 'done');
  assert.deepEqual(readFileSync(x.ws(w, 'prices.xlsx')), PRICES);

  await x.placed(w, 'in/sent.xlsx', PRICES, { origin: 'owner' });
  const copy = made(await x.edit(w, 'in/sent.xlsx'));
  assert.equal(copy['state'], 'copy');
  assert.match(textAt(copy, 'why'), /came with a message/);
  assert.deepEqual(readFileSync(x.ws(w, 'in/sent.xlsx')), PRICES);
  assert.ok(await isDearer(readFileSync(x.ws(w, textAt(copy, 'path')))));
  assert.equal(x.p.cards('approval').length, 0);
});

test('edit.unread: a bot that has not read the file in this conversation is sent to read it', async (t) => {
  const x = await editTools(t);
  x.put('papers/prices.xlsx', PRICES);
  const w = await x.p.atWork();
  const baseTag = await x.read(w, x.path('prices.xlsx'));
  await w.end();
  const other = await x.p.atWork();
  const c = await x.call(other, 'sheet', {
    ...{ op: 'edit', source: { path: x.path('prices.xlsx') }, baseTag, ...DEARER },
  });
  refusedWith(c, 'conflict', /read the file first/);
  // Nobody was shown what stands in it.
  assert.doesNotMatch(words(c), /Tea|10/);
  assert.deepEqual(x.bytes('prices.xlsx'), PRICES);
});

test('edit.status: after an edit the emptied sum has no value, and every other figure keeps its standing (rule 9)', async (t) => {
  const x = await editTools(t);
  const book = oneSheet([
    ['Item', 'Price', 'Twice'],
    ['Tea', 4, { v: 8, f: 'B2*2' }],
    ['Bread', 6, { v: 12, f: 'B3*2' }],
  ]);
  x.put('papers/prices.xlsx', book);
  const w = await x.p.atWork();
  made(await x.edit(w, x.path('prices.xlsx')));
  const q = said(
    await x.call(w, 'sheet', {
      ...{ op: 'query', source: { path: x.path('prices.xlsx') } },
      query: { table: 'Data!A1:C3', measures: [{ fn: 'sum', column: 'Twice', as: 'all' }] },
    }),
  );
  assert.equal(q['exact'], false);
  assert.deepEqual(
    q['rows'],
    [[{ n: '12' }]],
    'the one that hangs on nothing is still what the app worked out',
  );
  assert.match(JSON.stringify(q), /no_value/);
  assert.doesNotMatch(JSON.stringify(q), /unverified/);
});

test('edit.status: where the file itself says that its figures are not worked out, an edit makes none of them sure', async (t) => {
  const x = await editTools(t);
  const w = await x.p.atWork();
  const rows = [
    ['Item', 'Price', 'Twice'],
    ['Tea', 4, { v: 8, f: 'B2*2' }],
    ['Bread', 6, { v: 99, f: 'B3*2' }],
  ];
  for (const [name, more] of [
    ['open', 'calcCompleted="0"'],
    ['forced', 'forceFullCalc="1"'],
  ] as const) {
    const path = x.path(`${name}.xlsx`);
    x.put(`papers/${name}.xlsx`, oneSheet(rows, { book: { calc: `<calcPr ${more}/>` } }));
    made(await x.edit(w, path));
    const query = { table: 'Data!A1:C3', measures: [{ fn: 'max', column: 'Twice', as: 'most' }] };
    const q = said(await x.call(w, 'sheet', { op: 'query', source: { path }, query }));
    assert.equal(q['exact'], false);
    assert.match(JSON.stringify(q), /unverified/, name);
  }
});

test('edit.refused: what cannot be kept stops the edit with one sentence, and nothing is written', async (t) => {
  const x = await editTools(t);
  x.put('papers/prices.xlsx', PRICES);
  const w = await x.p.atWork();
  const set = (ref: string, value: JsonObject | string): JsonObject => ({
    changes: [{ op: 'set', sheet: 'Data', cells: [{ ref, value }] }],
  });
  refusedWith(await x.edit(w, x.path('prices.xlsx'), set('B4', { n: '1' })), 'needs_app', /formula/);
  refusedWith(await x.edit(w, x.path('prices.xlsx'), set('B2', '5')), 'invalid_argument', /B2/);
  refusedWith(await x.edit(w, x.path('prices.xlsx'), set('Z99', 'far')), 'needs_app', /Z99/);
  assert.deepEqual([x.bytes('prices.xlsx'), x.edits(), x.names()], [PRICES, [], ['prices.xlsx']]);
});

test('lookup.source: a table of one file is joined with one of another, with the labels of both', async (t) => {
  const x = await editTools(t);
  const w = await x.p.atWork();
  await x.placed(
    w,
    'sold.xlsx',
    oneSheet([
      ['Item', 'Sold'],
      ['Tea', 3],
      ['Bread', 2],
    ]),
    { origin: 'agent' },
  );
  x.put('papers/names.csv', 'Item;Kind\nTea;Drink\nBread;Food\n');
  const answer = said(
    await x.call(w, 'sheet', {
      ...{ op: 'query', source: { path: 'sold.xlsx' } },
      query: {
        table: 'Data!A1:B3',
        lookup: {
          ...{ source: { path: x.path('names.csv') }, table: 'Sheet1!A1:B3' },
          ...{ on: ['Item', 'Item'], take: ['Kind'] },
        },
        groupBy: ['Kind'],
        measures: [{ fn: 'sum', column: 'Sold', as: 'sold' }],
      },
    }),
  );
  assert.deepEqual(answer['exact'], true, JSON.stringify(answer));
  assert.deepEqual([...(answer['rows'] as unknown[][])].sort(), [
    ['Drink', { n: '3' }],
    ['Food', { n: '2' }],
  ]);
  const { labels } = x.labels.read(w.run.threadId);
  assert.deepEqual([labels.private, labels.privateSources], [true, [`folder:${x.folderId}`]]);

  // What stands in one file and not in the other is exact: no figure goes without its partner.
  x.put('papers/more.csv', 'Item;Kind\nTea;Drink\nMilk;Drink\n');
  const alone = said(
    await x.call(w, 'sheet', {
      ...{ op: 'query', source: { path: x.path('more.csv') } },
      query: {
        table: 'Sheet1!A1:B3',
        lookup: { source: { path: 'sold.xlsx' }, table: 'Data!A1:B3', on: ['Item', 'Item'], take: ['Sold'] },
        where: [{ field: 'Sold', op: 'empty' }],
        columns: ['Item'],
      },
    }),
  );
  assert.deepEqual([alone['rows'], alone['exact']], [[['Milk']], true], JSON.stringify(alone));

  // Reading on is bound to both files: here only the second one changes.
  const byKind = (after?: string): Promise<Called> =>
    x.call(w, 'sheet', {
      ...{ op: 'query', source: { path: 'sold.xlsx' } },
      query: {
        ...{ table: 'Data!A1:B3', columns: ['Item'], limit: 1, ...(after === undefined ? {} : { after }) },
        lookup: {
          ...{ source: { path: x.path('names.csv') }, table: 'Sheet1!A1:B3' },
          ...{ on: ['Item', 'Item'], take: ['Kind'] },
        },
        sort: [{ field: 'Kind', dir: 'asc' }],
      },
    });
  const page = said(await byKind());
  assert.deepEqual(page['rows'], [['Tea']]);
  const next = textAt(page, 'next');
  assert.deepEqual(said(await byKind(next))['rows'], [['Bread']]);
  x.put('papers/names.csv', 'Item;Kind\nTea;Food\nBread;Drink\n');
  refusedWith(await byKind(next), 'conflict', /changed since its first part/);
  assert.deepEqual(said(await byKind())['rows'], [['Bread']]);
});

test('doc.replace: a text in a letter is replaced in a copy, tracked, and the letter stays', async (t) => {
  const x = await editTools(t);
  const letter = makeWord({ body: para(text('Dear Sam, the rent is 900 euros.')) });
  x.put('papers/letter.docx', letter);
  const w = await x.p.atWork();
  const baseTag = await x.read(w, x.path('letter.docx'), 'doc');
  const source = { path: x.path('letter.docx') };
  const answer = made(
    await x.call(w, 'doc', { op: 'edit', source, baseTag, edits: [{ find: '900', replace: '950' }] }),
  );
  assert.equal(answer['state'], 'copy');
  const [line] = answer['diff'] as JsonObject[];
  assert.match(textAt(line ?? {}, 'before'), /the rent is 900 euros/);
  assert.match(textAt(line ?? {}, 'after'), /950/);
  assert.deepEqual(x.bytes('letter.docx'), letter);
  const path = textAt(answer, 'path');
  assert.match(path, /letter \(edited .*\)\.docx$/);
  const read = below(await x.call(w, 'doc', { op: 'read', source: { path }, part: 'text' }));
  assert.match(read, /the rent is 950 euros/);
  refusedWith(
    await x.call(w, 'doc', { op: 'edit', source, baseTag, edits: [{ find: 'moon', replace: 'sun' }] }),
    'not_found',
    /moon/,
  );
});

test('create: new files go into a folder of the owner without a question, are read back, and write over nothing', async (t) => {
  const x = await editTools(t);
  const w = await x.p.atWork();
  const sheets = [
    {
      name: 'Costs',
      columns: [{ name: 'Item' }, { name: 'Price', type: 'number', unit: 'EUR', total: 'sum' }],
      rows: [
        ['Tea', { n: '4.50' }],
        ['Bread', { n: '6.25' }],
      ],
    },
  ];
  const path = x.path('costs.xlsx');
  assert.equal(made(await x.call(w, 'sheet', { op: 'create', path, kind: 'xlsx', sheets }))['state'], 'done');
  refusedWith(
    await x.call(w, 'sheet', { op: 'create', path, kind: 'xlsx', sheets }),
    'conflict',
    /there already/,
  );
  const map = said(await x.call(w, 'sheet', { op: 'describe', source: { path } }));
  assert.match(JSON.stringify(map), /"unit":"EUR"/);
  for (const [name, args, says] of [
    ['plan.docx', { kind: 'docx', markdown: '# The plan\n\nFirst **this**.' }, /First this/],
    ['plan.pdf', { kind: 'pdf', markdown: '# The plan\n\nFirst **this**.' }, /First this/],
    ['plan.pptx', { kind: 'pptx', slides: [{ title: 'The plan', bullets: ['First this'] }] }, /First this/],
  ] as const) {
    made(await x.call(w, 'doc', { op: 'create', path: x.path(name), ...args } as unknown as JsonObject));
    const read = await x.call(w, 'doc', { op: 'read', source: { path: x.path(name) }, part: 'text' });
    assert.match(below(read), says, name);
  }
  assert.equal(x.p.cards('approval').length, 0);
  // Undo of new files moves them to the Trash.
  await x.undo();
  assert.deepEqual(x.names(), []);
});

test('create.guarded: whether a guarded folder has such a file already is told to nobody before they have signed', async (t) => {
  const x = await editTools(t);
  x.put('papers/.ssh/there.xlsx', PRICES);
  const heard = new Set<string>();
  for (const [name, isThere] of [
    ['.ssh/new.xlsx', false],
    ['.ssh/there.xlsx', true],
    ['.ssh/there.xlsx/in.xlsx', true],
  ] as const) {
    const w = await x.p.atWork();
    const c = await x.call(w, 'sheet', {
      ...{ op: 'create', path: x.path(name), kind: 'xlsx' },
      sheets: [{ name: 'Data', columns: [{ name: 'Item', type: 'text' }], rows: [['Tea']] }],
    });
    assert.equal(c.wait?.needs, 'approval', `${name}: ${words(c)}`);
    heard.add(JSON.stringify([c.content, c.isError, c.code ?? null]));
    const sheet = JSON.stringify(x.p.card(x.actionOf(c).id).body);
    assert.equal(sheet.includes('As it stands this cannot be done'), isThere, name);
    await x.answer(w, c, 'deny');
    await w.end();
  }
  assert.equal(heard.size, 1, [...heard].join('\n'));
});

test('create.unlistable: a new file in a guarded folder that nobody may list brings the sheet all the same', async (t) => {
  const x = await editTools(t);
  x.put('papers/Shut.app/.ssh/a.txt', 'a');
  const w = await x.p.atWork();
  chmodSync(x.path('Shut.app'), 0o300);
  try {
    const c = await x.call(w, 'sheet', {
      ...{ op: 'create', path: x.path('Shut.app/.ssh/new.xlsx'), kind: 'xlsx' },
      sheets: [{ name: 'Data', columns: [{ name: 'Item', type: 'text' }], rows: [['Tea']] }],
    });
    assert.equal(c.wait?.needs, 'approval', `the shut folder: ${words(c)}`);
    await x.answer(w, c, 'deny');
  } finally {
    chmodSync(x.path('Shut.app'), 0o700);
  }
  await w.end();
});

test('create.csv: a unit or a total that a CSV cannot hold is refused, and nothing is written', async (t) => {
  const x = await editTools(t);
  const w = await x.p.atWork();
  const path = x.path('costs.csv');
  const create = (more: JsonObject) => {
    const columns = [{ name: 'Item' }, { name: 'Amount', type: 'number', ...more }];
    const sheets = [{ name: 'Costs', columns, rows: [['Tea', { n: '4.5' }]] }];
    return x.call(w, 'sheet', { op: 'create', path, kind: 'csv', sheets });
  };
  refusedWith(await create({ unit: 'EUR' }), 'invalid_argument', /"Amount" has a unit/);
  refusedWith(await create({ total: 'sum' }), 'invalid_argument', /"Amount" has a total/);
  assert.deepEqual(x.names(), []);
  made(await create({}));
  assert.match(x.bytes('costs.csv').toString(), /^Item,Amount\r\nTea,4\.5\r\n$/);
});

test('formulas.asked: what the owner asked for counts in a new book, also after words of a stranger, and none becomes a text in silence', async (t) => {
  const x = await editTools(t);
  writeFileSync(x.path('prices.xlsx'), PRICES);
  const w = await x.p.atWork();
  x.taint(w);
  const PAID = [{ n: '4' }, { n: '6' }];
  const book = (name: string, last: Json, first: Json[] = PAID): JsonObject => ({
    ...{ op: 'create', path: x.path(name), kind: 'xlsx' },
    sheets: [{ name: 'Costs', columns: [{ name: 'Price' }], rows: [...first, last].map((c) => [c]) }],
  });
  const sheetOf = (name: string): string => partsOf(x.bytes(name)).get('xl/worksheets/sheet1.xml') ?? '';
  made(await x.call(w, 'sheet', book('sum.xlsx', { formula: '=SUM(A2:A3)' })));
  assert.match(sheetOf('sum.xlsx'), /<f>SUM\(A2:A3\)<\/f>/);
  made(await x.call(w, 'sheet', book('text.xlsx', "'=SUM(A2:A3)", ['four', 'six'])));
  assert.doesNotMatch(sheetOf('text.xlsx'), /<f>/);
  assert.match(textOf(partsOf(x.bytes('text.xlsx'))), />=SUM\(A2:A3\)</);

  const before = x.names();
  const unclear = await x.call(w, 'sheet', book('unclear.xlsx', '=SUM(A2:A3)'));
  assert.equal(unclear.isError, true);
  assert.match(words(unclear), /is a formula\. Give it as \{"formula": "=…"\}/);
  const changes = [{ op: 'set', sheet: 'Data', cells: [{ ref: 'B2', value: '=1+1' }] }];
  const into = await x.edit(w, x.path('prices.xlsx'), { changes });
  assert.equal(into.isError, true);
  assert.match(words(into), /None can be written into a sheet that is there yet/);
  assert.deepEqual([x.names(), x.bytes('prices.xlsx').equals(PRICES)], [before, true], 'nothing was written');
});

test('create.asks: a new document goes again with Undo, so nobody asks about an address in it', async (t) => {
  const x = await editTools(t);
  for (const [name, link] of [
    ['a.docx', 'https://shop.example/x?q=private'],
    ['b.docx', 'no link'],
  ] as const) {
    const w = await x.p.atWork();
    x.taint(w, { private: true, privateSources: ['mail:box'] });
    const c = await x.call(w, 'doc', {
      ...{ op: 'create', path: x.path(name), kind: 'docx', markdown: `See ${link}` },
    });
    made(c);
  }
  assert.deepEqual(x.names(), ['a.docx', 'b.docx']);
  await x.undo();
});

test('formats: other code of the daemon gets the checked bytes of a new and of a changed document', async (t) => {
  const x = await editTools(t, { workbooksChecked: false });
  const formats = x.p.port('formats');
  const { signal } = new AbortController();
  const markdown = 'Dear {{name}},\n\nthank you.';
  const made = await formats.build({ kind: 'docx', markdown }, { isUntrusted: true, signal });
  const change = { fill: { name: 'Robin', place: 'Graz' } };
  const letter = { name: 'letter.docx', bytes: made.bytes };
  const { bytes, told } = await formats.patch(letter, { op: 'text', change, isUntracked: false }, signal);
  assert.deepEqual(told['notFound'], ['place']);
  assert.notDeepEqual(bytes, made.bytes);
  const w = await x.p.atWork();
  await x.placed(w, 'letter.docx', bytes, { origin: 'agent' });
  const read = await x.call(w, 'doc', { op: 'read', source: { path: 'letter.docx' }, part: 'text' });
  assert.match(below(read), /Dear Robin/);
  // The gate for workbooks of the owner holds here too.
  const price: Change = { op: 'cells', changes: DEARER.changes, formulasAsText: false };
  await assert.rejects(
    formats.patch({ name: 'a.xlsx', bytes: PRICES }, price, signal),
    /not been checked by hand/,
  );
  // Why it could not be done names what stands in the file, and nobody has said here whose words those are.
  const cells = [{ ref: 'B2', value: { n: '5' } }];
  const wrong: Change = {
    op: 'cells',
    changes: [{ op: 'set', sheet: 'Nope', cells }],
    formulasAsText: false,
  };
  const failed = await formats
    .patch({ name: 'a.xlsx', bytes: PRICES }, wrong, signal)
    .catch((e: unknown) => e);
  assert.ok(failed instanceof Quoted, String(failed));
  assert.equal(failed.code, 'not_found');
});

test('pdf: a form is filled into a new file and read back', async (t) => {
  const x = await editTools(t);
  const w = await x.p.atWork();
  await x.placed(w, 'form.pdf', await madeForm(), { origin: 'owner' });
  await x.call(w, 'doc', { op: 'read', source: { path: 'form.pdf' } });
  const answer = made(
    await x.call(w, 'doc', {
      ...{ op: 'pdf', source: { path: 'form.pdf' }, to: 'filled.pdf', fields: { name: 'Robin Example' } },
    }),
  );
  assert.deepEqual([answer['state'], answer['path']], ['done', 'filled.pdf']);
  const read = await x.call(w, 'doc', { op: 'read', source: { path: 'filled.pdf' }, part: 'text' });
  assert.match(below(read), /Robin Example/);
  for (const more of [{}, { fields: { name: 'x' }, keep: '1' }])
    refusedWith(
      await x.call(w, 'doc', { op: 'pdf', source: { path: 'form.pdf' }, to: 'x.pdf', ...more }),
      'invalid_argument',
      /give `fields`/,
    );
});

test('notyet.kinds: a change that cannot be made has a row of the tool, and the wrong tool for a file has none', async (t) => {
  const x = await editTools(t);
  const w = await x.p.atWork();
  await x.placed(w, 'plain.pdf', makePdf([[[50, 700, 'no form']]]), { origin: 'owner' });
  await x.placed(w, 'prices.xlsx', PRICES, { origin: 'owner' });
  await x.read(w, 'plain.pdf', 'doc');
  await x.read(w, 'prices.xlsx');
  const fill = (path: string): ReturnType<typeof x.call> =>
    x.call(w, 'doc', { op: 'pdf', source: { path }, to: 'filled.pdf', fields: { name: 'x' } });
  const missing = await fill('plain.pdf');
  refusedWith(missing, 'unsupported', /^unsupported \(not_built\): the PDF has no form/);
  assert.equal(missing.unsupported?.what, 'Xinu Bot cannot make this change to a file yet.');
  refusedWith(await fill('prices.xlsx'), 'invalid_argument', /Only a PDF has fields/);
});

test('pdf: a form of an office is filled into a new file beside it, and the answer says what is not in it', async (t) => {
  const x = await editTools(t);
  const old = await officeForm(signer(t));
  x.put('papers/form.pdf', old);
  const w = await x.p.atWork();
  const form = await x.call(w, 'doc', { op: 'read', source: { path: x.path('form.pdf') }, part: 'form' });
  const name = /"([^"]*)" text: empty \(above: 1 Name of entity/.exec(below(form))?.[1] ?? '';
  const c = await x.call(w, 'doc', {
    ...{ op: 'pdf', source: { path: x.path('form.pdf') }, to: x.path('form filled.pdf') },
    fields: { [name]: 'Robin Q. Example' },
  });
  assert.deepEqual(made(c)['notes'], [
    'Filled in a copy. The publisher’s own signature is not in the copy.',
    'Nothing was signed. The signature and its date are for the owner to fill in.',
  ]);
  // The words of the form stand beside what went in, as its names of fields say nothing.
  assert.deepEqual(
    [made(c)['counts'], made(c)['diff']],
    [
      { fields: 1 },
      [
        {
          sheet: 'form',
          ref: name,
          before: '',
          after: 'Robin Q. Example',
          row: 'above: 1 Name of entity or person',
        },
      ],
    ],
  );
  assert.deepEqual([x.names(), x.bytes('form.pdf')], [['form filled.pdf', 'form.pdf'], old]);
  const read = await x.call(w, 'doc', {
    op: 'read',
    source: { path: x.path('form filled.pdf') },
    part: 'form',
  });
  assert.match(below(read), new RegExp(`${RegExp.escape(name)}" text: Robin Q\\. Example`));
});

test('form.search: a search that finds no field does not say that the form has none', async () => {
  const none = /There are no fields to fill here/;
  const notes = async (bytes: Buffer, o: { query?: string }): Promise<string> =>
    ((await readFile(bytes, { part: 'form', ...o })).notes ?? []).join('\n');
  const form = await madeForm();
  assert.equal((await readFile(form, { part: 'form', query: 'zebra' })).text, '');
  assert.doesNotMatch(await notes(form, { query: 'zebra' }), none);
  assert.match(await notes(await madeFile({ kind: 'pdf', markdown: 'Words.' }), {}), none);
});

test('signed.unclear: what nobody can judge is shown to the bot as a picture beside the answer', async (t) => {
  const x = await editTools(t);
  const [left = 0, bottom = 0] = placeOf(1);
  // A name in print beside the line: a signature, or the name of who is to sign.
  const form = await asks(['Rent', 'Signature of tenant'], {}, (pdf) => {
    pdf.getForm().removeField(pdf.getForm().getTextField('q1'));
    pdf.getPage(0).drawText('Robin Example', { x: left, y: bottom + 4, size: 10 });
  });
  x.put('papers/form.pdf', form);
  const w = await x.p.atWork();
  await x.call(w, 'doc', { op: 'read', source: { path: x.path('form.pdf') } });
  const c = await x.call(w, 'doc', {
    ...{ op: 'pdf', source: { path: x.path('form.pdf') }, to: x.path('new.pdf'), fields: { q0: '9' } },
  });
  const notes = (made(c)['notes'] as string[]).join('\n');
  assert.match(notes, /Nobody can tell from here.*page 1, at "Signature of tenant": "Robin Example"/);
  assert.doesNotMatch(notes, /Nothing was signed/);
  const pictures = c.content.filter((b) => b.type === 'image');
  assert.equal(pictures.length, 1);
  assert.deepEqual([pictures[0]?.mediaType, 'pictures' in made(c)], ['image/png', false]);
});

test('signed.unclear: a picture that cannot be kept is named, and the file that is there is not called missing', async (t) => {
  const x = await editTools(t);
  const [left = 0, bottom = 0] = placeOf(1);
  const form = await asks(['Rent', 'Signature of tenant'], {}, (pdf) => {
    pdf.getForm().removeField(pdf.getForm().getTextField('q1'));
    pdf.getPage(0).drawText('Robin Example', { x: left, y: bottom + 4, size: 10 });
  });
  x.put('papers/form.pdf', form);
  const w = await x.p.atWork();
  await x.call(w, 'doc', { op: 'read', source: { path: x.path('form.pdf') } });
  const blobs = x.p.port('blobs');
  const put = blobs.put.bind(blobs);
  t.mock.method(blobs, 'put', (...given: Parameters<typeof put>) =>
    given[1].mediaType === 'image/png' ? Promise.reject(new Error('the disk is full')) : put(...given),
  );
  const c = await x.call(w, 'doc', {
    ...{ op: 'pdf', source: { path: x.path('form.pdf') }, to: x.path('new.pdf'), fields: { q0: '9' } },
  });
  assert.match(
    (made(c)['notes'] as string[]).join('\n'),
    /The file is written\. A picture .* could not be kept/,
  );
  assert.deepEqual([x.names(), x.actionOf(c).state], [['form.pdf', 'new.pdf'], 'confirmed']);
});

test('signed.order: only words of the owner in this run order the change of a signed file', async (t) => {
  const x = await editTools(t);
  const letter = signedBy(makeWord({ body: para(text('We agree.')) }), certificate(t));
  x.put('papers/letter.docx', letter);
  const path = x.path('letter.docx');
  const edits = [{ find: 'agree', replace: 'disagree' }];
  const order = async (): ReturnType<typeof x.call> => {
    const w = await x.p.atWork();
    const baseTag = await x.read(w, path, 'doc');
    const c = await x.call(w, 'doc', { op: 'edit', source: { path }, baseTag, edits, signed: 'take_out' });
    await w.end();
    return c;
  };
  x.p.tx((tx) => tx.prepare("UPDATE devices SET kind = 'cli'").run([]));
  refusedWith(
    await order(),
    'conflict',
    /only when the owner asks for this change in a message of their own/,
  );
  assert.deepEqual(x.names(), ['letter.docx']);
  x.p.tx((tx) => tx.prepare("UPDATE devices SET kind = 'phone'").run([]));
  const answer = made(await order());
  assert.match((answer['notes'] as string[]).join(), /has to be signed again by Ana Example/);
  assert.deepEqual([answer['state'], x.bytes('letter.docx').equals(letter)], ['copy', true]);
});

test('edit.locked: a file with a password is told as something that only the owner can open, also through a change', async (t) => {
  const x = await editTools(t);
  const locked = Buffer.concat([
    Buffer.from('d0cf11e0a1b11ae1'.padEnd(2048, '0'), 'hex'),
    Buffer.from('EncryptedPackage', 'utf16le'),
  ]);
  x.put('papers/locked.xlsx', locked);
  const w = await x.p.atWork();
  const source = { path: x.path('locked.xlsx') };
  const c = await x.call(w, 'sheet', { op: 'edit', source, baseTag: digest(locked), ...DEARER });
  refusedWith(c, 'unsupported', /^unsupported \(needs_you\): .*password/);
  assert.deepEqual([x.bytes('locked.xlsx'), x.edits()], [locked, []]);
});
