import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { documentsModule } from '../../src/documents/module.ts';
import { makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { makeWord, para, table } from '../fixtures/workbooks/docs.ts';
import type { Typed } from '../support/fake-sheets.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import {
  type SheetsWorld,
  connectOneDrive,
  connectSheets,
  oneDriveWorld,
  sheetsWorld,
} from '../support/sheets-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import {
  BESIDE,
  BOOK,
  DONE,
  GOOGLE_BOOK,
  GOOGLE_SHEET,
  LOOKED_FOR,
  NO_UNDO,
  ONEDRIVE_BOOK,
  PART,
  PRICES,
  type Place,
  isQuiet,
  killedAt,
  resultsIn,
  says,
} from './support/killed.ts';
import { ANA, set } from './support/orders.ts';
import { PlainRunner } from './support/runner.ts';
import { calls } from './support/talk.ts';
import { remarked } from './support/workbooks-online.ts';

// What nobody has seen of an edit is not told as done, whenever the daemon stops, and an edit is of the file that this
// conversation has read, with the people around it who were there when it was allowed.

const FILE = 'prices-of-spring';
const NOBODY = { status: 500, body: '' };

/** From the batch on nobody can read the sheet. While no daemon runs that ends, and somebody may type into the cell. */
const unread = (typed: number | null): Place => ({
  ...{ source: { fileId: FILE }, back: NO_UNDO },
  put(web) {
    const world = sheetsWorld(web);
    const sheet = world.sheets.add({ id: FILE, name: 'Prices' });
    sheet.page('Data', PRICES);
    let isShut = false;
    world.sheets.instead = (r, when) => {
      if (r.method === 'POST' && when === 'after') isShut = true;
      return isShut && r.method === 'GET' ? NOBODY : null;
    };
    return Promise.resolve({
      connect: (d) => connectSheets(d, world),
      written: () => ({ times: sheet.batches.length, isRight: sheet.at('B2') === 5 }),
      meanwhile() {
        isShut = false;
        if (typed !== null) sheet.type('B2', typed);
      },
    });
  },
});

// Right after the receipt nothing has said yet what came of it, and the answer of the tool is not kept.
for (const point of ['online_ended', 'after_receipt_commit']) {
  test(`online.unseen: at ${point} an edit that nobody could read again is not told as done after a stop`, async (t) => {
    const x = await killedAt(t, point, unread(99));
    assert.deepEqual(x.atDeath, { times: 1, isRight: true });
    assert.deepEqual([x.written().times, x.ends()], [1, ['confirmed']]);
    const [told = ''] = x.told();
    assert.ok(PART.test(told) || LOOKED_FOR.test(told), told);
    assert.deepEqual(await x.rows(), ['settled']);
    assert.equal(x.receipt()['part'], true);
  });

  test(`online.unseen: at ${point} one that can be read again after the stop and is there is done`, async (t) => {
    const x = await killedAt(t, point, unread(null));
    assert.deepEqual([x.written(), x.ends()], [{ times: 1, isRight: true }, ['confirmed']]);
    const [told = ''] = x.told();
    assert.ok(DONE.test(told) || LOOKED_FOR.test(told), told);
    isQuiet(x.see);
    assert.deepEqual(await x.rows(), ['settled']);
    assert.equal(x.receipt()['part'], undefined);
  });
}

/** A copy that somebody saves over while no daemon runs. `isShut`: until then nobody can read it. */
const savedOver = (isShut: boolean): Place => ({
  ...{ source: { fileId: BOOK.id }, back: BESIDE },
  put(web) {
    const world = sheetsWorld(web);
    const old = world.drive.add(BOOK);
    let isOver = false;
    const copies = () => world.drive.files.filter((f) => f !== old);
    world.drive.instead = (path, r) =>
      isShut && !isOver && r.path.includes('alt=media') && copies().some((f) => path === `/${f.id}`)
        ? NOBODY
        : null;
    return Promise.resolve({
      connect: (d) => connectSheets(d, world),
      written: () => ({ times: copies().length, isRight: BOOK.body.equals(old.body) }),
      meanwhile() {
        isOver = true;
        for (const f of copies()) [f.body, f.rev] = [oneSheet([...PRICES, ['Jam', 7]]), f.rev + 1];
      },
    });
  },
});
for (const [point, isShut] of [
  ['online_copy_sent', false],
  ['online_copy_taken', false],
  ['online_copy_ended', true],
  ['after_receipt_commit', true],
] as const)
  test(`online.unseen: at ${point} a copy that holds something else is not told as done after a stop`, async (t) => {
    const x = await killedAt(t, point, savedOver(isShut));
    assert.deepEqual([x.atDeath, x.written()], [{ times: 1, isRight: true }, x.atDeath]);
    assert.deepEqual(x.ends(), ['confirmed']);
    const [told = ''] = x.told();
    assert.ok(PART.test(told) || LOOKED_FOR.test(told), told);
    assert.deepEqual(await x.rows(), ['settled']);
    assert.equal(x.receipt()['part'], true);
  });

const MILK = {
  ...{ op: 'append', table: { sheet: 'Data', range: 'A1:B3', headerRows: 1 } },
  rows: [{ Item: 'Milk', Price: { n: '3' } }],
};

const addMilk = { ...GOOGLE_SHEET, change: [MILK] };
for (const [point, place] of [
  ['online_ended', addMilk],
  ['before_receipt_commit', addMilk],
  ['online_copy_ended', GOOGLE_BOOK],
] as const)
  test(`online.repeat: after a successful read at ${point} a new conversation cannot repeat it silently`, async (t) => {
    const x = await killedAt(t, point, place);
    assert.deepEqual([x.atDeath.times, x.ends()], [1, ['confirmed']]);
    assert.equal(await x.d.ask(await x.d.thread(), 'Make the same change.'), 'succeeded');
    const reply = x.told().join(' ').replaceAll('\\', '');
    assert.equal(x.written().times, 1, reply);
    assert.match(reply, /it is there.*again: "dce_\w{26}"/);
    assert.deepEqual(await x.rows(), ['settled']);
  });

/** Somebody puts a row in at the top in the moment in which a new row goes out for the end. */
const crossed: Place = {
  ...{ source: { fileId: FILE }, back: NO_UNDO, change: [MILK] },
  put(web) {
    const world = sheetsWorld(web);
    const sheet = world.sheets.add({ id: FILE, name: 'Prices' });
    sheet.page('Data', PRICES);
    world.sheets.instead = (r, when) => {
      if (r.method === 'POST' && when === 'before') sheet.insert(2, 1);
      return null;
    };
    const right = JSON.stringify(['Item', null, 'Tea', 'Milk', 'Bread']);
    return Promise.resolve({
      connect: (d) => connectSheets(d, world),
      written: () => ({
        times: sheet.batches.length,
        isRight: JSON.stringify(sheet.column('A').slice(0, 5)) === right,
      }),
    });
  },
};
for (const point of ['online_sent', 'online_taken', 'online_before_end', 'online_ended'])
  test(`online.unseen: at ${point} a row between others than it was meant for is not told as done after a stop`, async (t) => {
    const x = await killedAt(t, point, crossed);
    assert.deepEqual([x.atDeath, x.written()], [{ times: 1, isRight: true }, x.atDeath]);
    assert.deepEqual(x.ends(), ['confirmed']);
    const [told = ''] = x.told();
    if (!LOOKED_FOR.test(told)) {
      assert.match(told, /only a part of it is there: .* tell the owner what is missing/);
      assert.match(told, /The new rows stand between others than they were meant for: .*Bread/);
    }
    assert.deepEqual(await x.rows(), ['settled']);
    const { part, misplaced } = x.receipt() as { part?: boolean; misplaced?: string[] };
    assert.equal(part, true);
    assert.match(String(misplaced?.[0]), /Bread/, 'the receipt names the place, whoever has looked');
  });

/** OneDrive writes a mark of its own into the copy, so that its cells alone can be compared with what was sent. */
const marked: Place = {
  ...ONEDRIVE_BOOK,
  put: (web) =>
    ONEDRIVE_BOOK.put(web, (one) => {
      one.marks = remarked;
    }),
};
for (const point of ['online_copy_taken', 'online_copy_ended'])
  test(`online.unseen: at ${point} a copy of which the cells alone were compared is told as that after a stop`, async (t) => {
    const x = await killedAt(t, point, marked);
    assert.deepEqual([x.atDeath, x.written()], [{ times: 1, isRight: true }, x.atDeath]);
    assert.deepEqual(x.ends(), ['confirmed']);
    const [told = ''] = x.told();
    assert.ok(/^done: read_back, of its cells alone\. /.test(told) || LOOKED_FOR.test(told), told);
    assert.deepEqual(await x.rows(), ['settled']);
    assert.deepEqual([x.receipt()['compared'], x.receipt()['part']], ['cells', undefined]);
  });

const tagIn = (result: string): string =>
  /"tag":"([0-9a-f]{64})"/.exec(result.replaceAll('\\', ''))?.[1] ?? assert.fail(result);

const withArchive = (rows: typeof PRICES, state: 'hidden' | 'veryHidden'): Buffer =>
  makeBook({
    sheets: [
      { name: 'Data', rows },
      { name: 'Archive', rows: [['Old prices']], state },
    ],
  });

for (const [kind, compared] of [
  ['cells', 'cells'],
  ['text', 'text'],
  ['renamed', 'sheets'],
  ['hidden', 'sheets'],
  ['veryHidden', 'sheets'],
  ['kind', 'kind'],
  ['length', 'length'],
  ['filled table row', 'length'],
] as const)
  test(`online.repeat: the immediate answer names the limit when the copy differs in its ${kind}`, async (t) => {
    const web = await startFixtureWeb(t);
    const world = oneDriveWorld(web);
    const emptyRow = kind === 'filled table row' ? table([['']]) : '';
    const letter = {
      id: 'letter',
      name: 'Letter.docx',
      body: makeWord({ body: para('The rent is 900.') + emptyRow }),
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    const isBook = compared !== 'text' && compared !== 'length';
    const book = kind === 'veryHidden' ? { ...BOOK, body: withArchive(PRICES, 'hidden') } : BOOK;
    const original = world.one.add(isBook ? book : letter);
    const before = Buffer.from(original.body);
    // For a change in the sheet list, even the new price is exactly as sent.
    const rows = [
      ['Item', 'Price'],
      ['Tea', 5],
      ['Bread', 6],
    ];
    world.one.marks = (f) => {
      if (kind === 'renamed') f.body = oneSheet(rows, { name: 'Spring' });
      else if (kind === 'hidden') f.body = oneSheet(rows, { state: 'hidden' });
      else if (kind === 'veryHidden') f.body = withArchive(rows, 'veryHidden');
      else if (kind === 'kind') f.body = letter.body;
      else if (kind === 'length') f.body = makeWord({ body: para('The rent is 950.') + para('More.') });
      else if (kind === 'filled table row')
        f.body = makeWord({ body: para('The rent is 950.') + table([['Paid']]) });
      else f.body = original.body;
    };
    const source = { fileId: original.id };
    const script = (seen: Seen): Turn => {
      const [read, edit] = resultsIn(seen);
      if (read === undefined)
        return isBook
          ? calls('sheet', { op: 'describe', source })
          : calls('doc', { op: 'read', source, part: 'outline' });
      if (edit !== undefined) return says('I checked the copy.');
      const args = { op: 'edit', source, baseTag: tagIn(read) };
      return isBook
        ? calls('sheet', { ...args, changes: [set(['B2', { n: '5' }])] })
        : calls('doc', { ...args, edits: [{ find: '900', replace: '950' }] });
    };
    const d = await wholeDaemon(t, script, {
      ...{ web, rules: mayConnect },
      swap: (m, folder) =>
        m.name === 'documents'
          ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
          : m,
    });
    await connectOneDrive(d, world);
    assert.equal(await d.ask(await d.thread(), 'Make a changed copy.'), 'succeeded');
    assert.equal(web.asked.filter((r) => r.host === 'files.1drv.com' && r.method === 'PUT').length, 1);
    assert.equal(world.one.files.length, 2);
    assert.ok(world.one.files.includes(original));
    assert.deepEqual([original.body, original.rev], [before, 1]);
    const reply = resultsIn(d.script.seen.at(-1)).at(-1)?.replaceAll('\\', '') ?? '';
    assert.match(reply, /"state":"partial"/);
    const saved = d.rows("SELECT online ->> '$.compared' AS scope FROM doc_edits");
    assert.deepEqual(
      saved.map((row) => row['scope']),
      [compared],
    );
    if (kind === 'cells' || kind === 'text') {
      assert.match(
        reply,
        kind === 'cells' ? /cells alone were compared/ : /text that a bot can read.*nothing else/,
      );
      assert.match(reply, /Nobody has compared the rest/);
    } else if (compared === 'length') {
      assert.match(reply, /different numbers of readable parts/);
      assert.match(reply, /No text was compared/);
      assert.doesNotMatch(reply, /number of paragraphs|text that a bot can read.*nothing else/);
    } else {
      assert.match(reply, kind === 'kind' ? /file types differ/ : /sheet names, order or visibility differ/);
      assert.match(reply, /No cells were compared/);
      assert.doesNotMatch(reply, /cells alone were compared/);
    }
    assert.doesNotMatch(reply, /each value and formula is there|That is the same/);
  });

const describes = (fileId: string): Turn => calls('sheet', { op: 'describe', source: { fileId } });
const edits = (fileId: string, baseTag: string): Turn =>
  calls('sheet', { op: 'edit', source: { fileId }, baseTag, changes: [set(['B2', { n: '5' }])] });

async function atWork(
  t: TestContext,
  says: (seen: Seen) => Turn,
): Promise<{
  d: WholeDaemon;
  world: SheetsWorld;
  add: (id: string, rows: Typed[][]) => ReturnType<SheetsWorld['sheets']['add']>;
}> {
  const web = await startFixtureWeb(t);
  const world = sheetsWorld(web);
  const d = await wholeDaemon(t, says, {
    ...{ web, rules: mayConnect },
    swap: (m, folder) =>
      m.name === 'documents'
        ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
        : m,
  });
  const add = (id: string, rows: Typed[][]): ReturnType<SheetsWorld['sheets']['add']> => {
    const sheet = world.sheets.add({ id, name: id });
    sheet.page('Data', rows);
    return sheet;
  };
  return { d, world, add };
}

test('online.unseen: a sheet is changed only by a conversation that has read that very sheet', async (t) => {
  const [FIRST, OTHER, BLIND] = ['Look at both.', 'Tea costs 5.', 'Now read it and do it.'];
  let tag = '';
  let told: string[] = [];
  const x = await atWork(t, (seen) => {
    const words = JSON.stringify(seen.blocks);
    const results = resultsIn(seen);
    if (words.includes(FIRST)) {
      if (results.length < 2) return describes(results.length === 0 ? 'one' : 'two');
      tag = tagIn(results[1] ?? '');
      return says('I have seen both.');
    }
    told = results;
    // It has read the first sheet, and knows of the second one only its digest.
    if (results.length === 0) return describes('one');
    if (results.length === 1) return edits('two', tag);
    if (!words.includes(BLIND)) return says('It was not done.');
    if (results.length === 2) return describes('two');
    return results.length === 3 ? edits('two', tagIn(results[2] ?? '')) : says('Tea costs 5 now.');
  });
  x.add('one', PRICES);
  const two = x.add('two', PRICES);
  await connectSheets(x.d, x.world);
  assert.equal(await x.d.ask(await x.d.thread(), FIRST), 'succeeded');
  const thread = await x.d.thread();
  assert.equal(await x.d.ask(thread, OTHER), 'succeeded');
  assert.match(told[1] ?? '', /read the file first in this conversation/);
  assert.deepEqual([two.batches.length, two.at('B2')], [0, 4]);
  assert.equal(await x.d.ask(thread, BLIND), 'succeeded');
  assert.deepEqual([two.batches.length, two.at('B2')], [1, 5], told.join('\n'));
});

test('online.unseen: a yes for a shared sheet is none once other people can open it, also when they are fewer', async (t) => {
  let told: string[] = [];
  const x = await atWork(t, (seen) => {
    told = resultsIn(seen);
    if (told.length === 0) return describes('one');
    return told.length === 1 ? edits('one', tagIn(told[0] ?? '')) : says('It was not done.');
  });
  const one = x.add('one', PRICES);
  one.file.others = [ANA];
  await connectSheets(x.d, x.world);
  assert.equal(await x.d.ask(await x.d.thread(), 'Tea costs 5.'), 'needs_owner');
  one.file.others = [];
  assert.equal(await x.d.settled(await x.d.approve(), 'needs_owner'), 'succeeded');
  assert.match(told[1] ?? '', /who can open the file is not what it was/);
  assert.deepEqual([one.batches.length, one.at('B2')], [0, 4]);
});
