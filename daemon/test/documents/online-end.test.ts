import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { EditJournal } from '../../src/documents/journal.ts';
import { REPEATED_ACTION, documentRows } from '../../src/documents/purge.ts';
import { COUNTED } from '../../src/engine/nights.ts';
import { removeRows } from '../../src/memory/purge/rows.ts';
import type { SheetMade } from '../fixtures/workbooks/book.ts';
import { refusedWith, words } from '../support/core-tools.ts';
import type { Typed } from '../support/fake-sheets.ts';
import { tempStore } from '../support/temp-store.ts';
import type { Called } from '../../src/tools/types.ts';
import type { OnlineLab } from './support/online.ts';
import { type Lab, ORDERS, PIECES, allowed, asBefore, done, lab } from './support/orders.ts';
import { type ExcelLab, STOCK, excelLab } from './support/workbooks-online.ts';

// How an edit ended is said by what the file holds: at its end, where empty rows follow, and after a batch of which only
// a part was done, there are several ways to read that.

const table = { sheet: 'Data', range: 'A1:E4', headerRows: 1 };
const gone = (at: string): JsonObject => ({ op: 'structure', kind: 'delete_rows', sheet: 'Data', at });
const append: JsonObject = {
  ...{ op: 'append', table },
  rows: [{ Order: 'B-1', Pieces: { n: '5' }, Price: { n: '1.5' } }],
};
const ALL = ['Order', 'A-1', 'A-2', 'A-3'];
const orders = (x: Lab): unknown[] => x.s.column('A').filter((v) => v !== null);
const inBook = (x: ExcelLab, rows: number): unknown[] =>
  Array.from({ length: rows }, (_, i) => x.book.at(`A${i + 1}`));
const inserts = (x: ExcelLab): number => x.book.done.filter((d) => d === 'POST /insert').length;

/** The service answers with an error, and nothing of it is carried out. */
const refuses = (x: Lab): void => {
  x.sheets.instead = (r, when) =>
    r.method === 'POST' && when === 'before' ? { status: 500, body: '' } : null;
};
const answers = (x: Lab): void => {
  x.sheets.instead = () => null;
};
/** Nobody could say what came of it, so the run is over, and the owner asks again in the same conversation. */
async function nextRun(x: Lab | ExcelLab): Promise<void> {
  await x.w.end();
  x.w = await x.p.atWork({ mode: 'ask', thread: x.w.ctx.run.threadId });
}
/** What the engine hears that asks after a stop, without what the end says beside that. */
async function lookedUp(x: OnlineLab, id: string): Promise<string | undefined> {
  const tool = (await x.tools.find('sheet', {} as never)) ?? assert.fail('no tool');
  const end = await tool.lookup?.('edit', { id } as never);
  if (end === undefined || typeof end === 'string') return end;
  return end.state === 'applied' && end.ref?.['part'] === true ? 'in_part' : end.state;
}

test('online.end: the last rows of a sheet are gone only when they are, whatever stands above them', async (t) => {
  const x = await lab(t);
  let waited = 0;
  x.waits = (ms) => void (waited += ms);
  const c = await x.edit(x.w, x.source, gone('4'));
  refuses(x);
  refusedWith(await x.answer(x.w, c), 'tool_failed', /nothing was changed/);
  assert.deepEqual([orders(x), x.sent(), waited, x.edits()], [ALL, 1, 185_000, []]);
  answers(x);
  assert.equal((await allowed(x, await x.edit(x.w, x.source, gone('4'))))['state'], 'done');
  assert.deepEqual(orders(x), ALL.slice(0, 3));
});

test('online.end: rows that were added last are taken back only when they are gone, and can be then', async (t) => {
  const x = await lab(t);
  x.waits = () => undefined;
  const more = done(await x.edit(x.w, x.source, append));
  refuses(x);
  refusedWith(await x.undo(x.w, more), 'tool_failed', /nothing was changed/);
  assert.deepEqual(orders(x), [...ALL, 'B-1']);
  answers(x);
  assert.equal(done(await x.undo(x.w, more))['state'], 'done');
  assert.deepEqual(orders(x), ALL);
});

test('online.end: above a total, rows that never came are told so, and nothing goes out twice', async (t) => {
  const x = await lab(t, { rows: [...ORDERS, ['Total', null, '=SUM(C2:C4)']] });
  x.waits = () => undefined;
  const total = (row: number): unknown[] => [x.s.at(`A${row}`), x.s.at(`C${row}`)];
  /** It goes out once and never arrives, and asked for again it is done. */
  const twice = async (what: string, act: () => Promise<Called>): Promise<JsonObject> => {
    const [sent, before, edits] = [x.sent(), x.s.column('C'), x.edits().length];
    refuses(x);
    refusedWith(await act(), 'tool_failed', /nothing was changed/);
    assert.deepEqual([x.sent() - sent, x.s.column('C'), x.edits().length], [1, before, edits], what);
    answers(x);
    const answer = done(await act());
    assert.equal(answer['state'], 'done', `${what} ${JSON.stringify(answer)}`);
    return answer;
  };
  const more = await twice('an added row', () => x.edit(x.w, x.source, append));
  assert.deepEqual(total(6), ['Total', '=SUM(C2:C5)']);
  await twice('its undo', () => x.undo(x.w, more));
  assert.deepEqual(total(5), ['Total', '=SUM(C2:C4)']);
  const less = await allowed(x, await x.edit(x.w, x.source, gone('4')));
  assert.deepEqual(total(4), ['Total', '=SUM(C2:C3)'], JSON.stringify(less));
  await twice('the undo of a deletion', () => x.undo(x.w, less));
  assert.deepEqual([...total(5), x.s.at('A4')], ['Total', '=SUM(C2:C4)', 'A-3']);
});

test('online.end: a balance below a row that never came is no sign that it did, also among rows that look alike', async (t) => {
  for (const last of ['Milk', 'Rice']) {
    const rows: Typed[][] = [
      ['Item', 'Paid', 'Balance'],
      ['Tea', 3, 3],
      ['Salt', 5, '=C2+B3'],
      ['Rice', 2, '=C3+B4'],
      [last, 2, '=C4+B5'],
    ];
    const x = await lab(t, { rows });
    x.waits = () => undefined;
    const change = {
      ...{ op: 'append', table: { sheet: 'Data', range: 'A1:C5', headerRows: 1 }, after: 3 },
      rows: [{ Item: 'Bread', Paid: { n: '7' } }],
    };
    refuses(x);
    refusedWith(await x.edit(x.w, x.source, change), 'tool_failed', /nothing was changed/);
    answers(x);
    const more = done(await x.edit(x.w, x.source, change));
    assert.equal(more['state'], 'done', JSON.stringify(more));
    refuses(x);
    refusedWith(await x.undo(x.w, more), 'tool_failed', /nothing was changed/);
    answers(x);
    assert.equal(done(await x.undo(x.w, more))['state'], 'done', last);
    assert.deepEqual([x.s.column('C').slice(3), x.sent()], [['=C3+B4', '=C4+B5'], 4]);
  }
});

/** The batch never reaches the sheet, and nobody can read it again until the run stops. */
async function lostBefore(x: Lab, change: JsonObject): Promise<{ editId: string; actionId: string }> {
  x.waits = () => undefined;
  x.sheets.instead = (r, when) => {
    if (r.method !== 'POST' || when !== 'before') return null;
    x.runner.isOpen = false;
    return { status: 500, body: '' };
  };
  await x.unsure(x.edit(x.w, x.source, change));
  x.runner.isOpen = true;
  answers(x);
  const [edit] = x.edits();
  assert.ok(edit);
  assert.equal(edit['state'], 'staged');
  return { editId: String(edit['id']), actionId: String(edit['action_id']) };
}

const balances: Typed[][] = [
  ['Item', 'Paid', 'Balance'],
  ['Tea', 3, 3],
  ['Salt', 5, '=C2+B3'],
  ['Rice', 2, '=C3+B4'],
  ['Rice', 2, '=C4+B5'],
  ['Rice', 2, '=C5+B6'],
];
const groceries = {
  ...{ op: 'append', table: { sheet: 'Data', range: 'A1:C6', headerRows: 1 }, after: 3 },
  rows: [
    { Item: 'Bread', Paid: { n: '7' } },
    { Item: 'Jam', Paid: { n: '8' } },
  ],
};

test('online.end: a balance alone cannot justify undo, even after partial recovery', async (t) => {
  for (const [row, outcome, state] of [
    [7, 'unknown', 'staged'],
    [4, 'in_part', 'settled'],
  ] as const) {
    const x = await lab(t, { rows: balances });
    const { editId, actionId } = await lostBefore(x, groceries);
    // At A7 both balances fit. Replacing Rice at A4 leaves only C6 looking like the new balance.
    x.s.type(`A${row}`, 'Bread');
    x.s.type(`B${row}`, 7);
    assert.equal(await lookedUp(x, actionId), outcome);
    assert.equal(await lookedUp(x, actionId), outcome);
    await nextRun(x);
    refusedWith(await x.undo(x.w, { editId }), 'conflict', /cannot tell which rows were added/);
    assert.deepEqual([x.sent(), x.s.at('C6'), x.edits()[0]?.['state']], [1, '=C5+B6', state]);
  }
});

test('online.end: undo needs the right count of each item in the rows it removes', async (t) => {
  const x = await lab(t, { rows: balances });
  const { editId, actionId } = await lostBefore(x, groceries);
  for (const row of [4, 5]) {
    x.s.type(`A${row}`, 'Bread');
    x.s.type(`B${row}`, 7);
  }
  x.s.type('A7', 'Jam');
  x.s.type('B7', 8);
  // The sheet as a whole has gained both items, but rows 4 and 5 hold Bread twice.
  assert.equal(await lookedUp(x, actionId), 'applied');
  await nextRun(x);
  refusedWith(await x.undo(x.w, { editId }), 'conflict', /changed these rows since/);
  assert.deepEqual([x.sent(), x.s.batches.length, x.s.at('C6')], [1, 0, '=C5+B6']);
  assert.deepEqual([x.s.at('A4'), x.s.at('A5'), x.s.at('A7')], ['Bread', 'Bread', 'Jam']);
});

test('online.end: matching groceries without every carried balance do not belong to a lost append', async (t) => {
  for (const first of [null, '=C6+B7']) {
    const x = await lab(t, { rows: balances });
    const { editId, actionId } = await lostBefore(x, groceries);
    x.s.type('A7', 'Bread');
    x.s.type('B7', 7);
    if (first !== null) x.s.type('C7', first);
    x.s.type('A8', 'Jam');
    x.s.type('B8', 8);
    // The counts settle the lookup. They stand below the rows above which they were to come, so it says no more than a
    // part, and what somebody typed must stay.
    assert.equal(await lookedUp(x, actionId), 'in_part');
    await nextRun(x);
    refusedWith(await x.undo(x.w, { editId }), 'conflict', /changed these rows since/);
    assert.deepEqual([x.sent(), x.s.batches.length, x.s.at('C6')], [1, 0, '=C5+B6']);
    assert.deepEqual([x.s.at('A7'), x.s.at('B7'), x.s.at('C7')], ['Bread', 7, first]);
    assert.deepEqual([x.s.at('A8'), x.s.at('B8'), x.s.at('C8')], ['Jam', 8, null]);
  }
});

test('online.end: a missing formula on a new row cannot make an older match safe to remove', async (t) => {
  const rows: Typed[][] = [
    ['Item', 'Paid', 'Balance'],
    ['Tea', 3, '=B2*2'],
    ['Salt', 5, '=B3*2'],
    ['Rice', 2, '=B4*2'],
    ['Bread', 7, '=B5*2'],
    ['Rice', 2, '=B6*2'],
  ];
  const x = await lab(t, { rows });
  const { editId, actionId } = await lostBefore(x, {
    op: 'append',
    table: groceries.table,
    rows: [{ Item: 'Bread', Paid: { n: '7' } }],
  });
  // The append to row 7 never arrived. The only new Bread is a hand-written one below it.
  x.s.type('A8', 'Bread');
  x.s.type('B8', 7);
  assert.equal(await lookedUp(x, actionId), 'applied');
  await nextRun(x);
  refusedWith(await x.undo(x.w, { editId }), 'conflict', /changed these rows since/);
  assert.deepEqual([x.sent(), x.s.batches.length], [1, 0]);
  assert.deepEqual([x.s.at('A5'), x.s.at('B5'), x.s.at('C5')], ['Bread', 7, '=B5*2']);
  assert.deepEqual([x.s.at('C6'), x.s.at('A8'), x.s.at('B8')], ['=B6*2', 'Bread', 7]);
});

test('online.end: a balance stays while a note keeps the added rows from going', async (t) => {
  const x = await lab(t, { rows: balances });
  const more = done(await x.edit(x.w, x.source, groceries));
  x.s.gives('A5', { note: 'keep this' });
  refusedWith(await x.undo(x.w, more), 'conflict', /changed these rows since/);
  assert.deepEqual([x.sent(), x.s.at('A5'), x.s.at('C6')], [1, 'Jam', '=C5+B6']);
});

const insertBlank = { op: 'structure', kind: 'insert_rows', sheet: 'Data', at: '5' };

test('online.end: undo after a stop leaves blank rows alone when an insertion never arrived', async (t) => {
  const x = await lab(t);
  const { editId, actionId } = await lostBefore(x, insertBlank);
  assert.equal(await lookedUp(x, actionId), 'unknown');
  await nextRun(x);
  refusedWith(await x.undo(x.w, { editId }), 'conflict', /cannot tell whether these rows were inserted/);
  assert.deepEqual([x.sent(), x.s.batches.length, x.edits()[0]?.['state']], [1, 0, 'staged']);
});

test('online.end: undo can remove a blank row when the service confirmed the insertion', async (t) => {
  const x = await lab(t);
  const [page] = x.s.pages;
  assert.ok(page);
  const before = page.size.rows;
  const more = done(await x.edit(x.w, x.source, insertBlank));
  assert.equal(page.size.rows, before + 1);
  assert.equal(done(await x.undo(x.w, more))['state'], 'done');
  assert.deepEqual([page.size.rows, x.sent()], [before, 2]);
});

test('online.end: a deletion of the last row that never came puts no row in twice when it is taken back', async (t) => {
  const x = await lab(t);
  x.waits = () => undefined;
  const c = await x.edit(x.w, x.source, gone('4'));
  let isBroken = false;
  x.sheets.instead = (r, when) => {
    if (r.method === 'POST' && when === 'before') isBroken = true;
    return isBroken && when === 'before' ? { status: 500, body: '' } : null;
  };
  const first = await x.unsure(x.answer(x.w, c));
  assert.ok(first === null || first.isError, first === null ? '' : words(first));
  const [row] = x.edits();
  assert.equal(row?.['state'], 'staged');
  answers(x);
  await nextRun(x);
  refusedWith(
    await x.undo(x.w, { editId: String(row['id']) }),
    'conflict',
    /holds what it held before this edit already/,
  );
  assert.deepEqual([orders(x), x.sent()], [ALL, 1]);
  // Whoever asks after a stop between the note of the sending and the sending hears the same.
  assert.equal(await lookedUp(x, String(row['action_id'])), 'not_applied');
  assert.deepEqual(x.edits(), []);
});

test('online.end: after a stop a value in the row of a neighbour is not told as never written', async (t) => {
  const x = await lab(t);
  x.waits = () => undefined;
  x.sheets.instead = (r, when) => {
    if (r.method !== 'POST') return null;
    if (when === 'before') {
      x.s.insert(2, 1);
      return null;
    }
    x.runner.isOpen = false;
    return { status: 502, body: '' };
  };
  const c = await x.unsure(x.edit(x.w, x.source, PIECES));
  assert.ok(c === null || c.isError);
  // What was meant for A-2 stands with A-1.
  assert.deepEqual([x.s.at('A3'), x.s.at('C3'), x.s.at('C4')], ['A-1', 12, 10]);
  x.runner.isOpen = true;
  answers(x);
  // The row that somebody put in shows once the sheet is held against what it was.
  const id = String(x.edits()[0]?.['action_id']);
  await nextRun(x);
  assert.equal(await looksAgain(x, id), 'confirmed');
  assert.equal(x.edits()[0]?.['state'], 'settled');
  // Which row it was is said by the receipt and by the card, as the answer of the tool would have said it.
  const { part, hit } = x.p.action(id).receipt?.ref ?? {};
  assert.ok(part === true && Array.isArray(hit), JSON.stringify(x.p.action(id).receipt));
  const names = hit.map(String).join('; ');
  assert.match(names, /C3.*A-1/);
  const cards = x.p.read((r) =>
    r.prepare("SELECT body FROM cards WHERE kind = 'notice' AND action_id = ?").all([id]),
  );
  const told = cards.map((c) => JSON.parse(String(c['body'])) as { text: string }).map((c) => c.text);
  assert.ok(
    told.some((text) => text.includes(`It came into other rows than its own: ${names}`)),
    told.join('\n'),
  );
});

/** The service takes the edit, and nobody can read the sheet again. The run ends, as nobody knows what came of it. */
async function unseen(x: Lab, change: JsonObject, named?: string): Promise<string> {
  x.sheets.instead = (r, when) => {
    if (r.method === 'POST' && when === 'after') x.runner.isOpen = false;
    return null;
  };
  const end = await x.unsure(named === undefined ? x.edit(x.w, x.source, change) : again(x, change, named));
  assert.ok(end === null || end.isError, end === null ? '' : words(end));
  answers(x);
  return String(x.edits().at(-1)?.['action_id']);
}
/** "Check again" on the card of an outcome that nobody knows. */
const looksAgain = async (x: OnlineLab, id: string): Promise<string> =>
  (await x.p.port('effects').reconcile(id)).state;

test('online.end: an edit that was taken and that nobody can read again stays unknown, whoever asks how often', async (t) => {
  const x = await lab(t);
  const id = await unseen(x, PIECES);
  const kept = (): unknown[] => {
    const [row] = x.edits();
    const { steps, base } = JSON.parse(String(row?.['online'])) as JsonObject;
    return [row?.['earlier'] === null, steps === undefined, base === undefined];
  };
  for (let n = 0; n < 3; n++) assert.equal(await looksAgain(x, id), 'unconfirmed');
  assert.deepEqual(kept(), [false, false, false], 'what a look compares with is still there');
  x.runner.isOpen = true;
  assert.equal(await looksAgain(x, id), 'confirmed');
  assert.deepEqual([kept(), x.sent()], [[true, true, true], 1], 'and it goes with the last look');
});

/** The same call, which names the edit of which it does the same once more. */
const again = async (x: Lab, change: JsonObject, id: string): Promise<Called> =>
  x.sheet(x.w, {
    ...{ op: 'edit', source: x.source, baseTag: await x.tag(x.w, x.source) },
    ...{ changes: [change], again: id },
  });
const idOf = (x: OnlineLab): string => String(x.edits()[0]?.['id']);

const other: JsonObject = {
  ...{ op: 'append', table: { ...table, range: 'A1:E5' } },
  rows: [{ Order: 'B-2', Pieces: { n: '1' }, Price: { n: '2' } }],
};

test('online.end: rows of which nobody knew whether they are there are looked for before they go out again', async (t) => {
  const x = await lab(t);
  const id = await unseen(x, append);
  x.runner.isOpen = true;
  await nextRun(x);
  refusedWith(await x.edit(x.w, x.source, append), 'conflict', /looked up, and it is there/);
  assert.deepEqual([orders(x), x.sent(), x.p.action(id).state], [[...ALL, 'B-1'], 1, 'confirmed']);
});

test('online.end: rows that a look has found go out once more only for a call that names them, whenever it comes', async (t) => {
  const x = await lab(t);
  await unseen(x, append);
  x.runner.isOpen = true;
  x.waits = () => undefined;
  // The bot has heard it and calls once more without a thought, in this run and in the next one.
  for (let n = 0; n < 2; n++) {
    await nextRun(x);
    for (const c of [
      await x.edit(x.w, x.source, append),
      await again(x, append, 'dce_01JZ0000000000000000000000'),
    ])
      refusedWith(c, 'conflict', new RegExp(`it is there.*again: "${idOf(x)}"`));
  }
  assert.deepEqual([orders(x), x.sent()], [[...ALL, 'B-1'], 1]);
  // The account has asked its service 60 things in this minute, and who can open the sheet is one more.
  await x.p.clock.advance(60_000);
  const named = idOf(x);
  assert.equal(done(await again(x, append, named))['state'], 'done', 'the owner is not asked for it');
  await x.p.clock.advance(60_000);
  refusedWith(await again(x, append, named), 'conflict', /nothing to repeat/);
  assert.deepEqual([orders(x), x.sent()], [[...ALL, 'B-1', 'B-1'], 2]);
  // Whoever wanted them twice has not to name that one any more.
  await x.p.clock.advance(60_000);
  assert.equal(done(await x.edit(x.w, x.source, append))['state'], 'done');
  assert.equal(x.sent(), 3);
});

test('online.end: an edit from before anybody wrote down whether it was seen holds back the same rows', async (t) => {
  const x = await lab(t);
  asBefore(x, await unseen(x, append));
  x.runner.isOpen = true;
  x.waits = () => undefined;
  await nextRun(x);
  for (let n = 0; n < 2; n++)
    refusedWith(await x.edit(x.w, x.source, append), 'conflict', /looked up, and it is there/);
  assert.deepEqual([orders(x), x.sent()], [[...ALL, 'B-1'], 1]);
  assert.equal(done(await x.edit(x.w, x.source, other))['state'], 'done');
  assert.deepEqual([orders(x), x.sent()], [[...ALL, 'B-1', 'B-2'], 2]);
});

test('online.end: that it was looked up in vain is said only of an edit that was looked up', async (t) => {
  const x = await lab(t);
  const { actionId } = await lostBefore(x, insertBlank);
  await nextRun(x);
  refusedWith(await x.edit(x.w, x.source, insertBlank), 'conflict', /looked up again, in vain/);
  assert.equal(x.p.action(actionId).state, 'unconfirmed');
  // As it is until its receipt is written: whoever carried it out has yet to say how it ended, and nobody else looks.
  x.p.tx((tx) => tx.prepare("UPDATE actions SET state = 'dispatched' WHERE id = ?").run([actionId]));
  const c = await x.edit(x.w, x.source, insertBlank);
  refusedWith(c, 'conflict', /it is not known yet what came of it/);
  assert.doesNotMatch(words(c), /in vain|looked up/);
  assert.equal(done(await x.edit(x.w, x.source, append))['state'], 'done', 'something else goes on');
  assert.deepEqual([orders(x), x.sent()], [[...ALL, 'B-1'], 2]);
});

test('online.end: another account of the same file does not put the same rows in again', async (t) => {
  const x = await lab(t);
  await unseen(x, append);
  x.runner.isOpen = true;
  x.waits = () => undefined;
  await nextRun(x);
  const account = x.account('google', { use: 'read_write', label: 'Sam once more' });
  const source = { ...x.source, account };
  refusedWith(await x.edit(x.w, source, append), 'conflict', /looked up, and it is there/);
  assert.deepEqual([orders(x), x.sent()], [[...ALL, 'B-1'], 1]);
});

test('online.end: where the account of an edit cannot look, another one of the same space does', async (t) => {
  for (const isGone of [false, true]) {
    const x = await lab(t);
    const id = await unseen(x, append);
    x.runner.isOpen = true;
    x.waits = () => undefined;
    const { account = '' } = x.source as { account?: string };
    if (isGone) x.p.tx((tx) => tx.prepare('DELETE FROM accounts WHERE id = ?').run([account]));
    else x.out.add(account);
    // Neither one of another space nor one at another service is any help.
    x.account('google', { space: 'personal' });
    x.account('microsoft');
    assert.equal(await looksAgain(x, id), 'unconfirmed');
    x.account('google', { label: 'Sam once more' });
    assert.equal(await looksAgain(x, id), 'confirmed', isGone ? 'gone' : 'signed out');
    assert.deepEqual([x.p.action(id).receipt?.ref['part'], x.sent()], [undefined, 1]);
  }
});

async function foundAfterRestore(x: Lab, id: string): Promise<void> {
  x.runner.isOpen = true;
  x.waits = () => undefined;
  // As after a restore: the set was made before it went out, and holds no bytes of the file.
  x.p.tx((tx) => {
    tx.prepare('UPDATE actions SET epoch = epoch - 1 WHERE id = ?').run([id]);
    tx.prepare(
      `UPDATE doc_edits SET state = 'staged', earlier = NULL,
         online = json_remove(json_set(online, '$.sentAt', NULL), '$.isTaken', '$.isUnseen')
       WHERE action_id = ?`,
    ).run([id]);
  });
  assert.equal(await looksAgain(x, id), 'confirmed');
  assert.equal(x.p.action(id).receipt?.ref['compared'], 'own', 'what is said of it is no more than was seen');
}

test('online.end: an edit that a backup has as not sent yet is looked for all the same', async (t) => {
  const x = await lab(t);
  await foundAfterRestore(x, await unseen(x, append));
});

test('online.end: purging a repeat found after restore leaves its original id used', async (t) => {
  const x = await lab(t);
  const first = await unseen(x, append);
  x.runner.isOpen = true;
  assert.equal(await looksAgain(x, first), 'confirmed');
  const named = idOf(x);
  await nextRun(x);
  const second = await unseen(x, append, named);
  assert.notEqual(second, first);
  await foundAfterRestore(x, second);
  const repeat = x.edits().find((e) => e['action_id'] === second) ?? assert.fail('no repeat');
  const edits = documentRows.find((p) => p.table === 'doc_edits') ?? assert.fail('missing purge');
  const refs = [String(repeat['id'])];
  const now = x.p.clock.now();
  x.p.tx((tx) => removeRows(tx, edits, { refs, tombstoneId: 'purge', now, digest: (s) => s }));
  await nextRun(x);
  refusedWith(await again(x, append, named), 'conflict', /nothing to repeat/);
  assert.equal(x.sent(), 2);
});

test('online.end: a clock jump cannot expire a used action from an old backup', async (t) => {
  const { store, blobs, clock, newId } = tempStore(t);
  const journal = new EditJournal({ clock, newId, store: () => store, blobs: () => blobs });
  const marker = `${REPEATED_ACTION}${newId('act')}`;
  const put = (key: string, value: string): void =>
    store.tx((tx) => {
      tx.prepare('INSERT OR REPLACE INTO meta (key, value, created_at) VALUES (?, ?, ?)').run([
        key,
        value,
        clock.now(),
      ]);
    });
  const used = () => store.readTx((r) => r.prepare('SELECT value FROM meta WHERE key = ?').get([marker]));
  put(marker, '1');
  put(COUNTED, String(clock.now()));
  clock.set(31 * 24 * 60 * 60_000);
  await journal.tidy(() => Promise.resolve(null));
  assert.ok(used());
  put(COUNTED, String(clock.now()));
  await journal.tidy(() => Promise.resolve(null));
  assert.equal(used(), undefined);
});

test('online.end: rows that a look finds not there go out again', async (t) => {
  const x = await lab(t);
  const { actionId } = await lostBefore(x, append);
  await nextRun(x);
  assert.equal(done(await x.edit(x.w, x.source, append))['state'], 'done');
  assert.deepEqual([orders(x), x.sent(), x.p.action(actionId).state], [[...ALL, 'B-1'], 2, 'failed']);
});

/** The orders without a table that the workbook names: the row at the end of one has no way back. */
const PLAIN: SheetMade = { name: 'Data', rows: STOCK[0]?.rows ?? [] };
const summary = (isProtected: boolean): SheetMade[] => [
  PLAIN,
  {
    ...{ name: 'Summary', isProtected },
    rows: [
      ['What', 'Sum'],
      ['Pieces', { f: 'SUM(Data!C2:C4)', v: 17 }],
    ],
  },
];
const sum = (x: ExcelLab): unknown => x.book.at('B2', 'Summary');

test('online.excel: rows do not come back where a sum on a protected sheet could not follow', async (t) => {
  const x = await excelLab(t, { sheets: summary(true) });
  const answer = await allowed(x, await x.edit(x.w, x.source, gone('4')));
  assert.equal(answer['state'], 'done', JSON.stringify(answer));
  assert.equal(sum(x), '=SUM(Data!C2:C3)');
  refusedWith(await x.undo(x.w, answer), 'needs_app', /Summary!B2 is protected/);
  assert.deepEqual([inBook(x, 4), x.book.batches], [['Order', 'A-1', 'A-2', null], 1]);
});

test('online.excel: an undo without the sum on another sheet is not done, says so, and goes on from there', async (t) => {
  const x = await excelLab(t, { sheets: summary(false) });
  const answer = await allowed(x, await x.edit(x.w, x.source, gone('4')));
  x.excel.refuses = (_, path) => (path.includes('Summary') ? 403 : null);
  const first = done(await x.undo(x.w, answer));
  assert.equal(first['state'], 'partial', JSON.stringify(first));
  assert.deepEqual(first['notWritten'], ['Summary!B2']);
  assert.deepEqual([inBook(x, 4), sum(x)], [ALL, '=SUM(Data!C2:C3)']);
  x.excel.refuses = () => null;
  const again = done(await x.undo(x.w, answer));
  assert.equal(again['state'], 'done', JSON.stringify(again));
  assert.deepEqual([inBook(x, 5), sum(x), inserts(x)], [[...ALL, null], '=SUM(Data!C2:C4)', 1]);
});

test('online.excel: a half undo among empty rows puts the row in once, however often it is asked for', async (t) => {
  const rows = [...PLAIN.rows, [], [null, null, { f: 'SUM(C2:C4)', v: 17 }]];
  for (const isLost of [false, true]) {
    const x = await excelLab(t, { sheets: [{ ...PLAIN, rows }] });
    const answer = await allowed(x, await x.edit(x.w, x.source, gone('4')));
    assert.equal(x.book.at('C5'), '=SUM(C2:C3)', JSON.stringify(answer));
    x.excel.refuses = (n) => (n === 2 ? 400 : null);
    if (isLost) x.excel.after = () => ({ status: 500, body: '' });
    const first = await x.unsure(x.undo(x.w, answer));
    assert.ok(first === null || first.isError, first === null ? '' : words(first));
    assert.deepEqual([x.book.at('A4'), x.book.at('C6'), inserts(x)], [null, '=SUM(C2:C3)', 1]);
    x.excel.refuses = () => null;
    x.excel.after = () => null;
    await nextRun(x);
    const again = done(await x.undo(x.w, answer));
    assert.equal(again['state'], 'done', JSON.stringify(again));
    assert.deepEqual([inBook(x, 5), x.book.at('C6'), inserts(x)], [[...ALL, null], '=SUM(C2:C4)', 1]);
  }
});

test('online.excel: where nobody can say how much of an undo is there, it does not go on', async (t) => {
  const x = await excelLab(t, { sheets: [PLAIN] });
  const few = { op: 'arrange', table, remove: [{ field: 'Pieces', op: 'lt', value: 5 }] };
  const answer = await allowed(x, await x.edit(x.w, x.source, few));
  assert.deepEqual(inBook(x, 3), ['Order', 'A-2', null], JSON.stringify(answer));
  // Both rows are in, and nothing stands below the last one that would show it.
  x.excel.refuses = (n) => (n === 3 ? 400 : null);
  const first = await x.unsure(x.undo(x.w, answer));
  assert.ok(first === null || first.isError, first === null ? '' : words(first));
  x.excel.refuses = () => null;
  await nextRun(x);
  const before = inserts(x);
  refusedWith(await x.undo(x.w, answer), 'conflict', /how much of these rows is back already/);
  assert.deepEqual([inserts(x), inBook(x, 4)], [before, ['Order', null, 'A-2', null]]);
});

test('online.end: a row that holds only a formula says whether the one above it has gone', async (t) => {
  const rows: Typed[][] = [...ORDERS, [], [null, null, '=SUM(C2:C4)']];
  const x = await lab(t, { rows });
  x.waits = () => undefined;
  // Row 5 is empty, and so it looks as if nothing had happened when it goes.
  const c = await x.edit(x.w, x.source, gone('5'));
  x.sheets.instead = (r, when) =>
    r.method === 'POST' && when === 'after' ? { status: 502, body: '' } : null;
  assert.equal((await allowed(x, c))['state'], 'done');
  assert.deepEqual([x.s.at('C5'), x.sent()], ['=SUM(C2:C4)', 1]);
});
