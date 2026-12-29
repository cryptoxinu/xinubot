import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Called } from '../../src/tools/types.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import type { Stored } from '../support/fake-cloud.ts';
import { type Content, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { makeWord, para, run } from '../fixtures/workbooks/docs.ts';
import { type OnlineLab, onlineTools } from './support/online.ts';
import { ANA, asBefore, done, set } from './support/orders.ts';
import { XLSX, remarked } from './support/workbooks-online.ts';

const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const RENT = oneSheet([
  ['Item', 'Price'],
  ['Tea', 4],
  ['Bread', 6],
]);
const DEARER = set(['B2', { n: '5' }]);
const NAME = /^Rent \(edited \d{4}-\d\d-\d\d\)\.xlsx$/;

interface Lab extends OnlineLab {
  f: Stored;
  w: AtWork;
  source: JsonObject;
}
type Suite = 'google' | 'microsoft';
async function lab(t: TestContext, suite: Suite, more: Partial<Stored> = {}): Promise<Lab> {
  const x = await onlineTools(t);
  const account = x.account(suite, { use: 'read_write' });
  const drive = suite === 'google' ? x.drive : x.one;
  const f = drive.add({ id: 'rent-book', name: 'Rent.xlsx', type: XLSX, body: RENT, ...more });
  return Object.assign(x, {
    ...{ f, w: await x.p.atWork({ mode: 'ask' }), source: { fileId: f.id, account } },
  });
}
const filesOf = (x: OnlineLab, suite: Suite): Stored[] => (suite === 'google' ? x.drive : x.one).files;
/** How often bytes of a file went out. */
const uploads = (x: OnlineLab): number => x.web.asked.filter((a) => a.method === 'PUT').length;
const sum = async (x: Lab, fileId: string): Promise<unknown> =>
  (
    await x.read(x.w, {
      ...{ op: 'query', source: { ...x.source, fileId } },
      query: { table: 'Data!A1:B3', measures: [{ fn: 'sum', column: 'Price', as: 'all' }] },
    })
  )['rows'];

for (const suite of ['google', 'microsoft'] as const)
  test(`online.copy: an Excel file at ${suite} gets a changed copy beside it, and stays as it is`, async (t) => {
    const x = await lab(t, suite, { folder: 'folder-of-rent' });
    // Nobody waits here for the next minute, in which the account may ask its service again.
    x.waits = () => undefined;
    const answer = done(await x.edit(x.w, x.source, DEARER));
    const copy = filesOf(x, suite).find((f) => f !== x.f) ?? assert.fail('no copy');
    assert.deepEqual([answer['state'], answer['name'], answer['fileId']], ['copy', copy.name, copy.id]);
    assert.match(copy.name, NAME);
    assert.equal(copy.folder, 'folder-of-rent');
    assert.deepEqual([x.f.body, x.f.rev, answer['unchanged']], [RENT, 1, 'Rent.xlsx']);
    assert.match(answer['why'] as string, /lets no program change such a file in its place/);
    assert.deepEqual([await sum(x, copy.id), await sum(x, x.f.id)], [[[{ n: '11' }]], [[{ n: '10' }]]]);
    // Its digest is that of the copy, so the next change goes on from there. A copy of a copy is the next one.
    const next = done(
      await x.sheet(x.w, {
        ...{ op: 'edit', source: { ...x.source, fileId: copy.id }, baseTag: answer['tag'] ?? '' },
        changes: [set(['B3', { n: '7' }])],
      }),
    );
    assert.match(next['name'] as string, /^Rent \(edited \d{4}-\d\d-\d\d 2\)\.xlsx$/);
    assert.deepEqual([filesOf(x, suite).length, uploads(x)], [3, 2]);
    assert.deepEqual(await sum(x, next['fileId'] as string), [[{ n: '12' }]]);
    refusedWith(await x.undo(x.w, answer), 'invalid_argument', /there is nothing to put back/);
  });

test('online.copy: a text in a letter is replaced in a copy beside it', async (t) => {
  const letter = makeWord({ body: para(run('The rent is 900 euros.')) });
  const x = await lab(t, 'microsoft', { id: 'letter!one', name: 'Letter.docx', type: WORD, body: letter });
  const tagged = said(await x.call(x.w, 'doc', { op: 'read', source: x.source, part: 'outline' }));
  const baseTag = ((tagged['file'] as JsonObject | undefined)?.['tag'] ?? tagged['tag']) as string;
  const edits = [{ find: '900', replace: '950' }];
  const answer = done(await x.call(x.w, 'doc', { op: 'edit', source: x.source, baseTag, edits }));
  assert.deepEqual([answer['state'], x.f.body], ['copy', letter]);
  assert.match(answer['name'] as string, /^Letter \(edited .*\)\.docx$/);
  const source = { ...x.source, fileId: answer['fileId'] as string };
  assert.match(words(await x.call(x.w, 'doc', { op: 'read', source, part: 'text' })), /rent is 950/);
});

test('online.copy: no file is ever replaced, also not one that gets the name in the last moment', async (t) => {
  const x = await lab(t, 'microsoft');
  x.one.instead = (path, r) => {
    if (r.method === 'POST' && path.endsWith('/createUploadSession')) {
      const name = decodeURIComponent(/:\/([^:]+):\//.exec(path)?.[1] ?? '');
      if (!x.one.files.some((f) => f.id === 'theirs'))
        x.one.add({ id: 'theirs', name, body: Buffer.from('theirs') });
    }
    return null;
  };
  refusedWith(await x.edit(x.w, x.source, DEARER), 'conflict', /it stays as it is/);
  assert.deepEqual([x.one.files.length, uploads(x), x.edits()], [2, 0, []]);
  assert.equal(Buffer.from(x.one.files[1]?.body ?? []).toString(), 'theirs');
  // The next one has another name.
  const answer = done(await x.edit(x.w, x.source, DEARER));
  assert.match(answer['name'] as string, / 2\)\.xlsx$/);
});

test('online.copy: after a lost answer the new file is looked for and never sent again', async (t) => {
  await t.test('it is there', async (t) => {
    for (const suite of ['google', 'microsoft'] as const) {
      const x = await lab(t, suite);
      x.waits = () => undefined;
      const lost = { status: 502, body: '' };
      if (suite === 'google') x.drive.after = (_, r) => (r.method === 'PUT' ? lost : null);
      else x.one.after = (path) => (path === '/bytes' ? lost : null);
      const answer = done(await x.edit(x.w, x.source, DEARER));
      const copies = filesOf(x, suite).filter((f) => f !== x.f);
      assert.deepEqual([answer['state'], answer['fileId']], ['copy', copies[0]?.id]);
      assert.deepEqual([copies.length, uploads(x)], [1, 1]);
    }
  });
  await t.test('it never came', async (t) => {
    const x = await lab(t, 'google');
    x.waits = () => undefined;
    x.drive.instead = (_, r) => (r.method === 'PUT' ? { status: 500, body: '' } : null);
    refusedWith(await x.edit(x.w, x.source, DEARER), 'tool_failed', /there is none\. Try again/);
    assert.deepEqual([x.drive.files.length, uploads(x), x.edits()], [1, 1, []]);
  });
});

test('online.copy: a folder that is closed to this app is said, and the copy lies at the top', async (t) => {
  const x = await lab(t, 'google', { folder: 'closed-folder' });
  x.drive.closed.add('closed-folder');
  const answer = done(await x.edit(x.w, x.source, DEARER));
  assert.match(answer['why'] as string, /only at the top of the drive/);
  assert.notEqual(x.drive.files[1]?.folder, 'closed-folder');
});

test('online.copy: marks that the drive of an organisation writes into a file change nothing of it', async (t) => {
  const x = await lab(t, 'microsoft');
  x.one.marks = remarked;
  assert.equal(done(await x.edit(x.w, x.source, DEARER))['state'], 'copy');
  // Another value in it is no such mark.
  x.one.marks = (f) => void (f.body = RENT);
  const answer = done(await x.edit(x.w, x.source, DEARER));
  assert.equal(answer['state'], 'partial');
  assert.match(answer['why'] as string, /somebody has saved it since/);
});

const HEADS = ['Item', 'Price', 'Weight'];
const book = (...rows: Content[][]): Buffer =>
  makeBook({ sheets: [{ name: 'Data', rows: [HEADS, ...rows] }] });
/** Shown without its digits behind the point. */
const about = (v: string | number): Content => ({ v, z: '0' });

test('online.copy: a copy counts as what was sent only with the same values, kinds and formulas in the same cells', async (t) => {
  const last = [null, null, about(6.2)];
  const variants: Record<string, Buffer> = {
    'another number that looks the same': book(['Tea', 5], [null, null, about(6.4)]),
    'a text that looks like the number': book(['Tea', 5], [null, null, about('6')]),
    'a formula with the same value': book(['Tea', 5], [null, null, { f: '3.1*2', v: 6.2, z: '0' }]),
    'a value in the row below': book(['Tea'], [null, 5, about(6.2)]),
  };
  for (const [what, body] of Object.entries(variants))
    await t.test(what, async (t) => {
      const x = await lab(t, 'microsoft', { body: book(['Tea', 4], last) });
      x.one.marks = (f) => void (f.body = body);
      const answer = done(await x.edit(x.w, x.source, DEARER));
      assert.equal(answer['state'], 'partial', JSON.stringify(answer));
      assert.match(answer['why'] as string, /somebody has saved it since/);
    });
  await t.test('the same in every cell', async (t) => {
    const x = await lab(t, 'microsoft', { body: book(['Tea', 4], last) });
    x.one.marks = remarked;
    const c = await x.edit(x.w, x.source, DEARER);
    assert.equal(done(c)['state'], 'copy', words(c));
    assert.match(done(c)['why'] as string, /its cells alone were compared.*Nobody has compared the rest/);
    assert.equal(x.actionOf(c).receipt?.ref['compared'], 'cells');
  });
});

test('online.copy: of a letter that the service has written into only the text is said to be the same', async (t) => {
  const letter = makeWord({ body: para(run('The rent is 900 euros.')) });
  const x = await lab(t, 'microsoft', { id: 'letter!one', name: 'Letter.docx', type: WORD, body: letter });
  const tagged = said(await x.call(x.w, 'doc', { op: 'read', source: x.source, part: 'outline' }));
  const baseTag = ((tagged['file'] as JsonObject | undefined)?.['tag'] ?? tagged['tag']) as string;
  x.one.marks = remarked;
  const edits = [{ find: '900', replace: '950' }];
  const c = await x.call(x.w, 'doc', { op: 'edit', source: x.source, baseTag, edits });
  const answer = done(c);
  assert.equal(answer['state'], 'copy');
  assert.match(
    answer['why'] as string,
    /the text that a bot can read .* and nothing else.*pictures and the look/,
  );
  assert.equal(x.actionOf(c).receipt?.ref['compared'], 'text');
});

/** The copy is made, and nobody can read it until `opens`. The run is over, and the owner asks again. */
async function unread(x: Lab): Promise<{ actionId: string; copy: Stored; opens: () => void }> {
  let isShut = true;
  x.drive.instead = (path, r) =>
    isShut && r.path.includes('alt=media') && x.drive.files.some((f) => f !== x.f && path === `/${f.id}`)
      ? { status: 500, body: '' }
      : null;
  const end = await x.unsure(x.edit(x.w, x.source, DEARER));
  assert.ok(end === null || end.isError, end === null ? '' : words(end));
  await x.w.end();
  x.w = await x.p.atWork({ mode: 'ask', thread: x.w.ctx.run.threadId });
  x.waits = () => undefined;
  return {
    actionId: String(x.edits()[0]?.['action_id']),
    copy: x.drive.files.find((f) => f !== x.f) ?? assert.fail('no copy'),
    opens: () => void (isShut = false),
  };
}

test('online.copy: one from before anybody wrote down whether it was seen is looked for before a second one is made', async (t) => {
  const x = await lab(t, 'google');
  const { actionId, copy, opens } = await unread(x);
  asBefore(x, actionId);
  opens();
  const sent = copy.body;
  copy.body = RENT;
  refusedWith(await x.edit(x.w, x.source, DEARER), 'conflict', /looked up again, in vain/);
  // Only the very bytes that went out say it now.
  copy.body = sent;
  refusedWith(await x.edit(x.w, x.source, DEARER), 'conflict', /looked up, and it is there/);
  assert.equal(uploads(x), 1);
  const [row] = x.edits();
  const answer = done(
    await x.sheet(x.w, {
      ...{ op: 'edit', source: x.source, baseTag: await x.tag(x.w, x.source) },
      ...{ changes: [DEARER], again: String(row?.['id']) },
    }),
  );
  assert.deepEqual([answer['state'], uploads(x)], ['copy', 2]);
});

test('online.copy: where the account of a copy cannot look, another one of the same space does', async (t) => {
  for (const isGone of [false, true]) {
    const x = await lab(t, 'google');
    const { actionId, copy, opens } = await unread(x);
    opens();
    const { account = '' } = x.source as { account?: string };
    if (isGone) x.p.tx((tx) => tx.prepare('DELETE FROM accounts WHERE id = ?').run([account]));
    else x.out.add(account);
    const looks = async (): Promise<string> => (await x.p.port('effects').reconcile(actionId)).state;
    assert.equal(await looks(), 'unconfirmed');
    x.account('google', { label: 'Sam once more' });
    // That another account does not see it says nothing.
    x.drive.files.splice(x.drive.files.indexOf(copy), 1);
    assert.equal(await looks(), 'unconfirmed');
    x.drive.files.push(copy);
    assert.equal(await looks(), 'confirmed', isGone ? 'gone' : 'signed out');
    assert.equal(uploads(x), 1);
  }
});

test('online.copy: the card says that it is a copy, how it is called and who can open it', async (t) => {
  const x = await lab(t, 'google', { others: [ANA] });
  const c = await x.edit(x.w, x.source, set(['A3', 'see https://example.org/x']));
  assert.equal(c.wait?.needs, 'approval', words(c));
  const card = JSON.stringify(x.p.card(x.actionOf(c).id).body);
  for (const has of [
    /Put a changed copy beside this file: Rent\.xlsx/,
    /Rent \(edited \d{4}-\d\d-\d\d\)\.xlsx/,
    /The old one stays as it is/,
    /Whoever can open the folder can open the new one, too/,
    /A3 .*Bread → see/,
    /example\.org\/x/,
  ])
    assert.match(card, has);
  assert.deepEqual([x.written('google'), x.drive.files.length], [[], 1]);
  // The file has changed while the owner was asked.
  x.drive.change(x.f, 'other bytes');
  const late: Called = await x.answer(x.w, c);
  assert.equal(late.isError, true);
  assert.equal(x.drive.files.length, 1);
});

test('online.copy: a copy in a folder that others can open asks first, also when the old file is private', async (t) => {
  for (const suite of ['google', 'microsoft'] as const) {
    const x = await lab(t, suite, { folder: 'team-folder' });
    const type = suite === 'google' ? 'application/vnd.google-apps.folder' : 'folder';
    const folder = (suite === 'google' ? x.drive : x.one).add({
      ...{ id: 'team-folder', name: 'Team', type, others: [ANA] },
    });
    const c = await x.edit(x.w, x.source, DEARER);
    assert.equal(c.wait?.needs, 'approval', words(c));
    assert.match(
      JSON.stringify(x.p.card(x.actionOf(c).id).body),
      /or its folder\. Whoever can open the folder/,
    );
    assert.equal(uploads(x), 0);
    assert.equal(done(await x.answer(x.w, c))['state'], 'copy');
    // One that nobody else can open asks nobody.
    folder.others = [];
    assert.equal(done(await x.edit(x.w, x.source, DEARER))['state'], 'copy');
  }
});

test('online.copy: a yes is for who can open the file and for who can open the folder, each by itself', async (t) => {
  for (const isFileShared of [true, false]) {
    const x = await lab(t, 'google', { folder: 'team-folder', others: isFileShared ? [ANA] : [] });
    const folder = x.drive.add({
      ...{ id: 'team-folder', name: 'Team', type: 'application/vnd.google-apps.folder' },
      others: isFileShared ? [] : [ANA],
    });
    const c = await x.edit(x.w, x.source, DEARER);
    assert.equal(c.wait?.needs, 'approval', words(c));
    // The two change places, and the wider one of both is what it was.
    [x.f.others, folder.others] = [folder.others, x.f.others];
    refusedWith(await x.answer(x.w, c), 'conflict', /who can open/);
    assert.equal(uploads(x), 0);
  }
});

test('online.copy: what no copy can do, and an account that may only read, are refused', async (t) => {
  const x = await lab(t, 'google');
  const insert = { op: 'structure', kind: 'insert_rows', sheet: 'Data', at: '2' };
  refusedWith(
    await x.edit(x.w, x.source, insert),
    'unsupported',
    /only in a sheet of Google, or in a workbook/,
  );
  x.p.tx((tx) => {
    tx.prepare(`UPDATE accounts SET config = json_set(config, '$.connection.use', 'read')`).run([]);
  });
  refusedWith(await x.edit(x.w, x.source, DEARER), 'policy_blocked', /Let bots edit/);
  assert.deepEqual([x.written('google'), x.drive.files.length], [[], 1]);
});
