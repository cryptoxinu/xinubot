import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { LookedUp } from '../../src/engine/types.ts';
import type { Called } from '../../src/tools/types.ts';
import { dayNumber } from '../support/fake-sheets.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import { ANA, PIECES, asked, done, lab, set } from './support/orders.ts';

test('online.own: a sheet that only the owner can open is changed unasked, in one batch, and read again', async (t) => {
  const x = await lab(t);
  // Nobody waits here for the next minute, in which the account may ask its service again.
  x.waits = () => undefined;
  const c = await x.edit(
    ...([x.w, x.source] as const),
    set(['C3', { n: '12' }], ['B4', { date: '2026-04-30' }], ['A2', '\'=IMPORTXML("a")']),
  );
  const answer = done(c);
  assert.equal(answer['state'], 'done');
  assert.deepEqual(
    [x.s.at('C3'), x.s.at('B4'), x.s.at('A2')],
    [12, dayNumber('2026-04-30'), '=IMPORTXML("a")'],
  );
  assert.deepEqual(answer['asText'], ['Data!A2']);
  const [batch = []] = x.s.batches;
  assert.equal(x.s.batches.length, 1);
  // Raw, so the service makes no formula of a text.
  assert.ok(JSON.stringify(batch).includes('{"stringValue":"=IMPORTXML(\\"a\\")"}'));
  assert.deepEqual([c.labels?.private, c.labels?.untrusted, c.origin], [true, true, 'untrusted']);
  const diff = answer['diff'] as { ref: string; before: string; after: string }[];
  assert.deepEqual(
    diff.find((d) => d.ref === 'C3'),
    {
      ...{ sheet: 'Data', ref: 'C3', before: '10', after: '12', column: 'Pieces', row: 'A-2' },
    },
  );

  // The digest of the answer is that of the sheet as it is now, so the next edit goes on from it.
  const second = await x.sheet(x.w, {
    ...{ op: 'edit', source: x.source, baseTag: answer['tag'] ?? '', changes: [set(['C3', { n: '13' }])] },
  });
  done(second);
  const back = done(await x.undo(x.w, said(second)));
  assert.deepEqual([back['state'], x.s.at('C3'), x.s.batches.length], ['done', 12, 3]);
  refusedWith(await x.undo(x.w, said(second)), 'conflict', /undone already/);
  done(await x.undo(x.w, answer));
  assert.deepEqual(
    [x.s.at('A2'), x.s.at('B4'), x.s.at('C3')],
    ['A-1', dayNumber('2026-04-01'), 10],
    'as before the first edit',
  );
});

test('online.own: what somebody else has changed since is never overwritten, and all else of theirs stays', async (t) => {
  const x = await lab(t);
  const baseTag = await x.tag(x.w, x.source);
  const edit = (...changes: JsonObject[]): Promise<Called> =>
    x.sheet(x.w, { op: 'edit', source: x.source, baseTag, changes });
  // The very cell: nothing of the edit is done, also not the cell that nobody has touched.
  x.s.type('C3', 77);
  const c = await edit(set(['C3', { n: '12' }], ['D2', { n: '9' }]));
  refusedWith(c, 'conflict', /C3 held "10" and holds "77"/);
  assert.deepEqual([x.sent(), x.s.at('C3'), x.s.at('D2')], [0, 77, 2.5]);
  // Rows above it have moved it, and another cell is new: it is found by what names its row.
  x.s.insert(2, 2);
  x.s.type('A2', 'A-0');
  x.s.type('D6', 13);
  const answer = done(await edit(set(['D2', { n: '9' }])));
  assert.deepEqual([x.s.at('D4'), x.s.at('D2'), x.s.at('D6'), x.s.at('C5')], [9, null, 13, 77]);
  assert.equal((answer['diff'] as JsonObject[])[0]?.['ref'], 'D4');
  // Its row is gone.
  x.s.remove(4, 1);
  refusedWith(await edit(set(['D2', { n: '8' }])), 'conflict', /row of Data!D2 is not what it was/);
  assert.equal(x.sent(), 1);
  // Undo leaves what somebody has typed over the edit.
  const next = done(await x.edit(x.w, x.source, set(['A2', 'B-0'], ['A3', 'B-1'])));
  x.s.type('A2', 'Theirs');
  const back = done(await x.undo(x.w, next));
  assert.deepEqual([x.s.at('A2'), x.s.at('A3')], ['Theirs', null]);
  assert.match(JSON.stringify(back['notes']), /A2: somebody has put/);
});

test('online.own: a value typed after the last look is replaced, and whoever is asked was told so', async (t) => {
  const x = await lab(t, { isShared: true });
  const c = await x.edit(x.w, x.source, PIECES);
  assert.match(asked(x, c), /What somebody types there in the seconds until it goes out is replaced/);
  x.sheets.instead = (r, when) => {
    if (r.method === 'POST' && when === 'before') x.s.type('C3', 55);
    return null;
  };
  const answer = done(await x.answer(x.w, c));
  assert.deepEqual([x.s.at('C3'), answer['state']], [12, 'done']);
});

test('online.own: what is not there right after the batch is told', async (t) => {
  const x = await lab(t);
  x.sheets.instead = (r, when) => {
    if (r.method === 'POST' && when === 'after') x.s.type('C3', 56);
    return null;
  };
  const answer = done(await x.edit(x.w, x.source, set(['C3', { n: '12' }], ['C2', { n: '5' }])));
  assert.deepEqual([answer['state'], answer['notWritten']], ['partial', ['Data!C3']]);
  assert.match(answer['why'] as string, /somebody has changed these places/);
});

test('online.shared: others who can open it are said on the card, and nothing goes out before the yes', async (t) => {
  const x = await lab(t, { isShared: true });
  const c = await x.edit(x.w, x.source, set(['C3', { n: '12' }], ['A4', 'https://example.org/x']));
  const card = asked(x, c);
  for (const has of [
    /Orders 2026/,
    /Other people can open it/,
    /C3 \(A-2, Pieces\): 10 → 12/,
    /example\.org\/x/,
  ])
    assert.match(card, has);
  assert.equal(x.sent(), 0);
  assert.deepEqual(x.actionOf(c).target['access'], 'shared');
  const answer = done(await x.answer(x.w, c));
  assert.deepEqual([answer['state'], x.s.at('C3'), x.sent()], ['done', 12, 1]);
  // The owner says no.
  const no = await x.edit(x.w, x.source, set(['C3', { n: '99' }]));
  asked(x, no);
  await x.answer(x.w, no, 'deny');
  assert.deepEqual([x.s.at('C3'), x.sent()], [12, 1]);
});

test('online.shared: a sheet that is published to the web is one that others see', async (t) => {
  const x = await lab(t);
  x.s.file.isPublished = true;
  const c = await x.edit(x.w, x.source, PIECES);
  assert.match(asked(x, c), /Other people can open it/);
  assert.equal(x.sent(), 0);
  await x.answer(x.w, c, 'deny');
  // Nobody can say it: then it asks, too.
  x.s.file.isPublished = false;
  x.drive.instead = (path) => (path.endsWith('/revisions') ? { status: 403, body: '{}' } : null);
  const other = await x.edit(x.w, x.source, PIECES);
  assert.match(asked(x, other), /Nobody can say here who else can open it/);
  await x.answer(x.w, other, 'deny');
  x.drive.instead = () => null;
  assert.equal(done(await x.edit(x.w, x.source, PIECES))['state'], 'done');
});

test('online.shared: what somebody writes there while the owner is asked stops the edit', async (t) => {
  const x = await lab(t, { isShared: true });
  const c = await x.edit(x.w, x.source, PIECES);
  asked(x, c);
  x.s.type('C3', 11);
  refusedWith(await x.answer(x.w, c), 'conflict', /C3 held "10" and holds "11"/);
  assert.deepEqual([x.sent(), x.s.at('C3')], [0, 11]);
  // What does not touch the edit does not stop it.
  const d = await x.edit(x.w, x.source, PIECES);
  x.s.insert(2, 1);
  x.s.type('A2', 'A-0');
  assert.equal(done(await x.answer(x.w, d))['state'], 'done');
  assert.deepEqual([x.s.at('C4'), x.s.at('C3')], [12, 3]);
});

test('online.shared: an undo that would put back something else than was allowed is not carried out', async (t) => {
  const x = await lab(t, { isShared: true });
  const c = await x.edit(x.w, x.source, set(['C2', { n: '5' }], ['C3', { n: '12' }]));
  asked(x, c);
  const back = await x.undo(x.w, done(await x.answer(x.w, c)));
  asked(x, back);
  x.s.type('C3', 55);
  refusedWith(await x.answer(x.w, back), 'conflict', /not what it was when this was allowed/);
  assert.deepEqual([x.sent(), x.s.at('C2'), x.s.at('C3')], [1, 5, 55]);
});

test('online.shared: a share that is added between the check and the sending stops it', async (t) => {
  // Each time that it is asked who can open the sheet, somebody else can from then on.
  for (const at of [1, 2, 3, 4]) {
    const x = await lab(t);
    let n = 0;
    x.drive.instead = (_, r) => {
      if (/permissions/.test(decodeURIComponent(r.path)) && ++n === at) x.s.file.others.push(ANA);
      return null;
    };
    const c = await x.edit(x.w, x.source, PIECES);
    if (n < at) {
      assert.ok(at > 2, `it was asked only ${n} times`);
      assert.equal(done(c)['state'], 'done');
      continue;
    }
    assert.notEqual(
      c.isError === false && c.wait === undefined,
      true,
      `asked for the ${at}. time: ${words(c)}`,
    );
    assert.deepEqual([x.sent(), x.s.at('C3')], [0, 10]);
  }
});

test('online.lost_answer: it is looked for and never sent again', async (t) => {
  await t.test('it was carried out', async (t) => {
    const x = await lab(t);
    x.waits = () => undefined;
    x.sheets.instead = (r, when) =>
      r.method === 'POST' && when === 'after' ? { status: 502, body: '' } : null;
    const answer = done(await x.edit(x.w, x.source, PIECES));
    assert.deepEqual([answer['state'], x.s.at('C3'), x.sent()], ['done', 12, 1]);
    done(await x.undo(x.w, answer));
    assert.equal(x.s.at('C3'), 10);
  });
  await t.test('it comes late', async (t) => {
    const x = await lab(t);
    let body = '';
    x.sheets.instead = (r, when) => {
      if (r.method !== 'POST' || when !== 'before') return null;
      body = r.body;
      return { status: 503, body: '' };
    };
    let waited = 0;
    x.waits = (ms) => {
      waited += ms;
      if (waited > 30_000 && body !== '') {
        x.s.carryOut((JSON.parse(body) as { requests: JsonObject[] }).requests);
        body = '';
      }
    };
    assert.equal(done(await x.edit(x.w, x.source, PIECES))['state'], 'done');
    assert.deepEqual([x.s.at('C3'), x.sent()], [12, 1]);
  });
  await t.test('it never came', async (t) => {
    const x = await lab(t);
    let waited = 0;
    x.waits = (ms) => void (waited += ms);
    x.sheets.instead = (r, when) =>
      r.method === 'POST' && when === 'before' ? { status: 500, body: '' } : null;
    const c = await x.edit(x.w, x.source, PIECES);
    refusedWith(c, 'tool_failed', /nothing was changed\. It can be tried again/);
    assert.deepEqual([x.s.at('C3'), x.sent(), waited, x.edits()], [10, 1, 185_000, []]);
    assert.equal(x.actionOf(c).state, 'failed');
  });
  await t.test('nobody can say it', async (t) => {
    const x = await lab(t);
    x.waits = () => undefined;
    x.sheets.instead = (r, when) => {
      if (r.method !== 'POST' || when !== 'before') return null;
      x.s.type('C3', 31);
      return { status: 500, body: '' };
    };
    const c = await x.unsure(x.edit(x.w, x.source, PIECES));
    assert.ok(c === null || c.isError);
    assert.deepEqual([x.s.at('C3'), x.sent()], [31, 1]);
    const [row] = x.edits();
    assert.equal(row?.['state'], 'staged', 'it stays open for the lookup of the engine');
  });
});

test('online.quiet: a service that is busy is asked once more when it is time, and no third time', async (t) => {
  const BUSY = { status: 429, body: '{}', headers: { 'retry-after': '2' } };
  for (const times of [1, 2]) {
    const x = await lab(t);
    let [n, waited] = [0, 0];
    x.waits = (ms) => void (waited += ms);
    x.sheets.instead = (r, when) => (r.method === 'POST' && when === 'before' && ++n <= times ? BUSY : null);
    const c = await x.edit(x.w, x.source, PIECES);
    assert.deepEqual([x.sent(), waited], [2, 2_000]);
    if (times === 1) assert.equal(done(c)['state'], 'done');
    else refusedWith(c, 'timeout', /no more requests/);
    assert.deepEqual([x.s.at('C3'), x.edits().length], times === 1 ? [12, 1] : [10, 0]);
  }
});

test('online.switch: without the word of the owner for this account nothing is changed', async (t) => {
  const x = await lab(t, { use: 'read' });
  refusedWith(await x.edit(x.w, x.source, PIECES), 'policy_blocked', /Let bots edit/);
  assert.equal(x.sent(), 0);
  // Taken back while the owner is asked.
  const y = await lab(t, { isShared: true });
  const c = await y.edit(y.w, y.source, PIECES);
  asked(y, c);
  y.p.tx((tx) => {
    tx.prepare(`UPDATE accounts SET config = json_set(config, '$.connection.use', 'read')`).run([]);
  });
  refusedWith(await y.answer(y.w, c), 'policy_blocked', /Let bots edit/);
  assert.deepEqual([y.sent(), y.s.at('C3')], [0, 10]);
});

test('online.refuse: what is not changed there is said, and nothing goes out', async (t) => {
  const x = await lab(t);
  const range = { startRowIndex: 0, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 2 };
  x.s.page(
    'Named',
    [
      ['Place', 'Pieces'],
      ['shelf', 1],
    ],
    { tables: [{ name: 'Places', range }] },
  );
  // It is read before each edit, for a bot that only gets a no is stopped after some of them.
  const edit = async (more: JsonObject): Promise<Called> => {
    const baseTag = await x.tag(x.w, x.source);
    return x.sheet(x.w, { op: 'edit', source: x.source, baseTag, changes: [PIECES], ...more });
  };
  refusedWith(
    await edit({ to: 'copy' }),
    'invalid_argument',
    /changed in its place alone, so leave out "copy"/,
  );
  refusedWith(await edit({ signed: 'blank' }), 'invalid_argument', /leave out "blank"/);
  for (const [changes, code, why] of [
    [[set(['E3', { n: '1' }])], 'needs_app', /holds a formula/],
    [[{ ...set(['A1', 'Name']), sheet: 'Named' }], 'needs_app', /the name of a column of the table "Places"/],
    [[set(['C3', { n: '10' }])], 'invalid_argument', /holds these values already/],
    [[set(['C99', { n: '1' }])], 'needs_app', /has 24 rows/],
    [
      [PIECES, { op: 'structure', kind: 'insert_rows', sheet: 'Data', at: '2' }],
      'invalid_argument',
      /of their own/,
    ],
    [
      [{ op: 'structure', kind: 'insert_rows', sheet: 'Data' }],
      'invalid_argument',
      /has kind and sheet and at/,
    ],
  ] as [JsonObject[], string, RegExp][])
    refusedWith(await edit({ changes }), code, why);
  refusedWith(await edit({ baseTag: '0'.repeat(64) }), 'conflict', /Read it again/);
  await x.placed(x.w, 'here.csv', 'a,b\n1,2\n');
  const insert = { op: 'structure', kind: 'insert_rows', sheet: 'here', at: '2' };
  refusedWith(
    await edit({ source: { path: 'here.csv' }, changes: [insert] }),
    'unsupported',
    /only in a sheet online/,
  );
  assert.equal(x.sent(), 0);
  // Another conversation has read nothing of it, whatever else it has read.
  const baseTag = await x.tag(x.w, x.source);
  const other = await x.p.atWork({ mode: 'ask' });
  const same = { op: 'edit', source: x.source, baseTag, changes: [PIECES] };
  refusedWith(await x.sheet(other, same), 'conflict', /read the file first/);
  x.sheets.add({ id: 'orders-2025', name: 'Orders 2025' }).page('Data', [['Order'], ['Z-1']]);
  await x.tag(other, { ...x.source, fileId: 'orders-2025' });
  refusedWith(await x.sheet(other, same), 'conflict', /read the file first/);
  assert.equal(x.sent(), 0);
  // It has read this one as it is now, and not as another conversation did before.
  x.s.type('C4', 6);
  await x.tag(other, x.source);
  refusedWith(await x.sheet(other, same), 'conflict', /Read it again/);
  assert.equal(x.sent(), 0);
});

test('online.lost_answer: after a stop the engine looks at the sheet, and no batch goes out again', async (t) => {
  const x = await lab(t);
  x.waits = () => undefined;
  // It was carried out, and whoever waited was stopped in the middle.
  x.sheets.instead = (r, when) => {
    if (r.method === 'POST' && when === 'after') x.runner.isOpen = false;
    return r.method === 'POST' && when === 'after' ? { status: 502, body: '' } : null;
  };
  const c = await x.unsure(x.edit(x.w, x.source, PIECES));
  assert.ok(c === null || c.isError);
  assert.equal(x.edits()[0]?.['state'], 'staged');
  const id = String(x.edits()[0]?.['action_id']);
  x.runner.isOpen = true;
  const tool = (await x.tools.find('sheet', {} as never)) ?? assert.fail('no tool');
  const look = (): Promise<LookedUp | undefined> =>
    tool.lookup?.('edit', { id } as never) ?? Promise.resolve(undefined);
  assert.equal(await look(), 'applied');
  assert.deepEqual([x.edits()[0]?.['state'], x.sent(), x.s.at('C3')], ['settled', 1, 12]);
  assert.equal(await look(), 'applied', 'and once more without a request');
  // An edit that never went out, as after a stop between its row and the sending.
  x.p.tx((tx) => {
    tx.prepare("UPDATE doc_edits SET state = 'staged', online = json_set(online, '$.sentAt', NULL)").run([]);
  });
  assert.equal(await look(), 'not_applied');
  assert.deepEqual(x.edits(), []);
});
