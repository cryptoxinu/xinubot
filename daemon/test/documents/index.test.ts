import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import type { Host } from '../../src/host.ts';
import type { PurgePlace } from '../../src/ports.ts';
import { forgetFiles } from '../../src/store/file-records.ts';
import { openOf } from '../../src/store/index.ts';
import { purgeOwn } from '../../src/store/purge.ts';
import type { AtWork } from '../support/engine-start.ts';
import { words } from '../support/core-tools.ts';
import { until } from '../support/model-lab.ts';
import { typed } from '../support/temp-store.ts';
import { makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { makePdf, makeWord, para } from '../fixtures/workbooks/docs.ts';
import { IndexDouble } from './support/index-double.ts';
import { documentTools } from './support/tools.ts';

const SPACE = 'work';
const GUESTS = oneSheet([
  ['Guest', 'Nights'],
  ['Ada', 3],
  ['Ben', 4],
]);

async function lab(t: TestContext) {
  const index = new IndexDouble();
  const places: [Host, PurgePlace][] = [];
  const x = await documentTools(t, { search: () => index, places: (...at) => void places.push(at) });
  const [given] = places;
  const [host, place] = given ?? assert.fail();
  // Files that come are seen from the start of the module on.
  assert.equal(await host.need('documents'), 'ready');
  return {
    ...{ x, host, index, place },
    describes: async (w: AtWork, path: string, tool = 'sheet'): Promise<void> => {
      const op = tool === 'sheet' ? { op: 'describe' } : { op: 'read' };
      const c = await x.call(w, tool, { ...op, source: { path } });
      assert.equal(c.isError, false, words(c));
    },
    rows: () => x.p.read((r) => r.prepare('SELECT * FROM doc_files ORDER BY id').all()),
    /** Purges the messages of a conversation. A file that was never read has no reference yet that would go with them. */
    forgets: (thread: string): void =>
      x.p.tx((tx) => {
        const all = tx.prepare('SELECT id FROM messages WHERE thread_id = ?').all([thread]);
        purgeOwn(
          tx,
          'messages',
          all.map((m) => String(m['id'])),
          'tmb_x',
        );
      }),
    /** A message of the owner with a file. The run that it starts is left alone. */
    sends: async (thread: string, bytes: Buffer, name: string): Promise<string> => {
      const blob = await x.sent(bytes);
      const file = {
        type: 'attachment',
        blob,
        name,
        mediaType: 'application/octet-stream',
        size: bytes.length,
      };
      const blocks = [...typed('Here'), { ...file, inputKind: 'attached' }] as unknown as MessageBlock[];
      x.p.say(thread, blocks);
      return blob;
    },
  };
}

test('index.entries: the file with its heads comes first, then its rows, once for the same bytes', async (t) => {
  const { x, index, describes, rows } = await lab(t);
  const w = await x.p.atWork();
  await x.placed(w, 'guests.xlsx', GUESTS);
  await describes(w, 'guests.xlsx');
  const [version] = [...index.whole.values()];
  assert.equal(version?.coverage, 'full');
  assert.deepEqual(
    version.entries.map((e) => [e.locator, e.title, e.text]),
    [
      ['', 'guests.xlsx', 'Sheet Data\nData!A1:B3: Guest, Nights'],
      ['Data!A1:B3 row 2', 'guests.xlsx, Data, row 2', 'Guest: Ada; Nights: 3'],
      ['Data!A1:B3 row 3', 'guests.xlsx, Data, row 3', 'Guest: Ben; Nights: 4'],
    ],
  );
  assert.match(version.source.id, /^dfl_/);
  assert.equal(version.source.labels.untrusted, true, 'a file of a stranger stays one in the search');

  const batches = index.batches.length;
  await describes(w, 'guests.xlsx');
  assert.equal(index.batches.length, batches, 'the same bytes are not given again');
  // The owner of the file has saved it again: the new entries take the place of the old ones.
  await x.placed(
    w,
    'guests.xlsx',
    oneSheet([
      ['Guest', 'Nights'],
      ['Cleo', 1],
      ['Dan', 2],
    ]),
  );
  await describes(w, 'guests.xlsx');
  assert.equal(rows().length, 1);
  const here = { space: SPACE, thread: w.run.threadId };
  assert.deepEqual([index.find('Ada', here).length, index.find('Cleo', here).length], [0, 1]);
});

test('index.entries: when the search has let go of them, they are given again to who uses the file', async (t) => {
  const { x, index, describes } = await lab(t);
  const w = await x.p.atWork();
  await x.placed(w, 'guests.xlsx', GUESTS);
  await describes(w, 'guests.xlsx');
  assert.equal(index.whole.size, 1);
  index.whole.clear();
  await describes(w, 'guests.xlsx');
  assert.equal(index.whole.size, 1);
});

test('index.entries: what does not fit is said, in batches of 100, and a long table is found by its heads only', async (t) => {
  const { x, index, describes } = await lab(t);
  const w = await x.p.atWork();
  // 40 tables of 30 rows are more than 500 entries.
  const sheets = Array.from({ length: 40 }, (_, i) => ({
    name: `House ${i}`,
    rows: [['Guest', 'Nights'], ...Array.from({ length: 30 }, (_, n) => [`Guest ${i} ${n}`, n])],
  }));
  await x.placed(w, 'houses.xlsx', makeBook({ sheets }));
  await describes(w, 'houses.xlsx');
  const [many] = [...index.whole.values()];
  assert.equal(many?.coverage, 'partial');
  assert.deepEqual(index.batches, [100, 100, 100, 100, 100]);
  assert.match(many.entries[0]?.text ?? '', /^Sheet House 0\n/);
  for (const e of many.entries) assert.ok(e.title.length + e.text.length <= 2000);

  const long = Array.from({ length: 3000 }, (_, n) => [`Guest ${n}`, n]);
  await x.placed(w, 'long.xlsx', oneSheet([['Traveller', 'Nights'], ...long]));
  await describes(w, 'long.xlsx');
  const second = [...index.whole.values()][1];
  assert.deepEqual([second?.entries.length, second?.coverage], [1, 'partial']);
  assert.match(second?.entries[0]?.text ?? '', /Traveller/);
});

test('index.entries: a document is read for the search after the answer, and a file of the owner when it comes', async (t) => {
  const { x, index, describes, sends } = await lab(t);
  const w = await x.p.atWork();
  await x.placed(
    w,
    'trip.docx',
    makeWord({ body: para('Trip', 'Heading1') + para('The ferry is at nine.') }),
  );
  await describes(w, 'trip.docx', 'doc');
  const here = { space: SPACE, thread: w.run.threadId };
  await until('the words of the document', () => index.find('ferry', here).length === 1);

  const thread = x.p.thread();
  await sends(thread, makePdf([[[50, 800, 'The museum is closed on Monday']]]), 'museum.pdf');
  await sends(thread, Buffer.from('no document'), 'note.txt');
  await sends(thread, Buffer.from('PK\u0003\u0004 and no more'), 'broken.xlsx');
  await until('the page', () => index.find('museum is closed', { space: SPACE, thread }).length === 1);
  const jobs = x.runner.jobs.length;
  // Nothing is read while nobody asks and nothing comes: not by the upkeep either.
  await x.p.clock.advance(3600_000);
  assert.ok(x.runner.jobs.length <= jobs + 1, 'the broken file at most');
  assert.equal(index.whole.size, 2);
});

test('index.scope: a file is found where its reference may be read: in its thread, its space, or not at all', async (t) => {
  const { x, index, describes, sends, rows } = await lab(t);
  const alone = x.p.thread();
  x.p.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'ent_ben' WHERE id = ?").run([alone]));
  const open = x.p.thread();
  await sends(alone, GUESTS, 'guests.xlsx');
  await until('its entries', () => index.whole.size === 1);
  assert.equal(index.find('Ada', { space: SPACE, thread: alone }).length, 1);
  assert.equal(index.find('Ada', { space: SPACE, thread: open }).length, 0, 'not from another conversation');
  // The same bytes in an open conversation are a reference of their own.
  await sends(open, GUESTS, 'guests.xlsx');
  await until('the second reference', () => index.whole.size === 2);
  assert.equal(index.find('Ada', { space: SPACE, thread: open }).length, 1);
  assert.equal(index.find('Ada', { space: 'home', thread: x.p.thread('home') }).length, 0);

  const yes = await x.addFolder(
    join(
      x.put(
        'yes/a.xlsx',
        oneSheet([
          ['Yes', 'No'],
          ['Eve', 1],
          ['Fay', 2],
        ]),
      ),
      '..',
    ),
  );
  const no = await x.addFolder(
    join(
      x.put(
        'no/b.xlsx',
        oneSheet([
          ['Yes', 'No'],
          ['Gus', 1],
          ['Hal', 2],
        ]),
      ),
      '..',
    ),
    'read',
    { signs: { index: false } },
  );
  const w = await x.p.atWork();
  await describes(w, join(x.owner, 'yes/a.xlsx'));
  await describes(w, join(x.owner, 'no/b.xlsx'));
  const at = { space: SPACE, thread: open };
  assert.deepEqual([index.find('Eve', at).length, index.find('Gus', at).length], [1, 0]);
  assert.ok(
    rows().some((r) => String(r['place']).includes(no)),
    'it was read, and the owner said no to the search',
  );
  // A folder that was closed takes its references with it.
  x.p.tx((tx) => tx.prepare('UPDATE folders SET revoked_at = 1 WHERE id = ?').run([yes]));
  await x.p.clock.advance(11 * 60_000);
  await until('the upkeep', () => index.find('Eve', at).length === 0);
  assert.ok(!rows().some((r) => String(r['place']).includes(yes)));
});

test('index.scope: the name of a file in a private conversation, or in another space, goes nowhere else', async (t) => {
  const { x, host, index, sends, rows } = await lab(t);
  const [alone, open, home] = [x.p.thread(), x.p.thread(), x.p.thread('home')];
  x.p.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'ent_ben' WHERE id = ?").run([alone]));
  const blob = await sends(alone, GUESTS, 'for-ben.xlsx');
  await until('its entries', () => index.whole.size === 1);
  const blobs = host.port('blobs');
  const renewed = async (at: { space: string; threadId: string }): Promise<void> => {
    const before = [...index.whole.values()][0];
    host.port('docText').again(blob, { ...at, blobs });
    if (at.threadId === alone)
      await until('they are made again', () => [...index.whole.values()][0] !== before);
  };
  // Words of its scanned pages were found by a look from an open conversation, and from one of another space (BR8-34).
  await renewed({ space: SPACE, threadId: open });
  await renewed({ space: 'home', threadId: home });
  // What waits for nobody is done in its order, so with this one the others are over.
  await renewed({ space: SPACE, threadId: alone });
  for (const at of [
    { space: SPACE, thread: open },
    { space: 'home', thread: home },
  ])
    assert.deepEqual(index.find('for-ben', at), []);
  assert.ok(index.find('for-ben', { space: SPACE, thread: alone }).length > 0);
  assert.equal(rows().length, 1);
});

test('index.scope: a file that its conversation let go meanwhile gets no new entries, and nothing fails', async (t) => {
  const { x, host, index, sends, rows } = await lab(t);
  const thread = x.p.thread();
  const blob = await sends(thread, GUESTS, 'guests.xlsx');
  await until('its entries', () => index.whole.size === 1);
  x.p.tx((tx) => openOf(tx).db.prepare('DELETE FROM file_refs WHERE thread_id = ?').run([thread]));
  host.port('docText').again(blob, { space: SPACE, threadId: thread, blobs: host.port('blobs') });
  assert.equal(rows()[0]?.['indexed_tag'], null);
});

test('index.scope: a file goes with the last message that has it, where that message was said and nowhere else', async (t) => {
  const { x, index, place, sends, rows } = await lab(t);
  const [open, second, alone, home] = [x.p.thread(), x.p.thread(), x.p.thread(), x.p.thread('home')];
  x.p.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'ent_ben' WHERE id = ?").run([alone]));
  for (const thread of [open, second, alone, home]) await sends(thread, GUESTS, 'guests.xlsx');
  // One of the space, one of the conversation with Ben, and one of the other space.
  await until('the references', () => index.whole.size === 3);
  const idOf = (space: string, thread: string | null) =>
    rows().find((r) => r['space'] === space && r['thread_id'] === thread)?.['id'];
  const said = (thread: string): string =>
    String(x.p.read((r) => r.prepare('SELECT id FROM messages WHERE thread_id = ?').get([thread]))?.['id']);
  const goes = async (...refs: string[]) => ((await place.derived?.(refs))?.items ?? []).map((i) => i.ref);

  assert.deepEqual(await goes(said(open)), [], 'the second message still has it');
  assert.deepEqual(await goes(said(open), said(second)), [idOf(SPACE, null)]);
  assert.deepEqual(await goes(open, second), [idOf(SPACE, null)], 'whole conversations');
  assert.deepEqual(await goes(said(alone)), [idOf(SPACE, alone)]);
  assert.deepEqual(await goes(said(home)), [idOf('home', null)]);
});

test('index.scope: a space that has let a file go finds nothing of it, though another one still has it', async (t) => {
  const { x, index, describes } = await lab(t);
  const spaces = ['work', 'personal'];
  const holders: string[] = [];
  for (const space of spaces) {
    const file = await x.known(GUESTS, { space });
    holders.push(`step ${holders.length + 1}`);
    const w = await x.p.atWork({ thread: x.p.thread(space) });
    await describes(w, file);
    await w.end();
  }
  const found = (): number[] =>
    spaces.map((space) => index.find('Ada', { space, thread: x.p.thread(space) }).length);
  assert.deepEqual(found(), [1, 1]);
  x.p.tx((tx) => {
    forgetFiles(tx, holders[1] ?? '');
  });
  await x.p.clock.advance(11 * 60_000);
  await until('the upkeep', () => found()[1] === 0);
  assert.deepEqual(found(), [1, 0]);
});

test('index.scope: a purge while a file is read or its entries are given leaves nothing', async (t) => {
  const { x, index, place, describes, rows } = await lab(t);
  /** In a conversation of its own, as the same call again and again ends a run. */
  const used = async (): Promise<void> => {
    const w = await x.p.atWork();
    await x.placed(w, 'guests.xlsx', GUESTS);
    await describes(w, 'guests.xlsx');
    await w.end();
  };
  const ids = (): string[] => rows().map((r) => String(r['id']));
  const purge = (): Promise<void> => place.remove(ids(), 'tmb_x', []);

  // While it is read for the second time.
  const w = await x.p.atWork();
  await x.placed(w, 'guests.xlsx', GUESTS);
  await describes(w, 'guests.xlsx');
  assert.equal(index.whole.size, 1);
  x.runner.after = purge;
  await describes(w, 'guests.xlsx');
  assert.deepEqual([rows(), index.whole.size], [[], 0]);
  x.runner.after = () => Promise.resolve();

  // Before the entries are whole.
  index.between = () => void purge();
  await used();
  assert.deepEqual([rows(), index.whole.size], [[], 0]);
  index.between = () => undefined;

  // What the owner forgets is found by its name, and with the conversation that it belongs to.
  await used();
  const [hit = assert.fail()] = await place.find('GUESTS');
  assert.deepEqual([[hit.ref], hit.preview], [ids(), 'guests.xlsx']);
  assert.match((await place.read?.([hit.ref]))?.[0]?.text ?? '', /files\/guests\.xlsx/);
  assert.deepEqual(await place.find('nobody'), []);
  // Part of a word is no hit, and a word that is too short to mean one thing is not looked for.
  assert.deepEqual([await place.find('guest'), await place.find('in')], [[], []]);
  const thread = String(rows()[0]?.['thread_id']);
  assert.deepEqual((await place.derived?.([thread]))?.items, [hit]);
  await purge();
  assert.deepEqual([rows(), index.whole.size], [[], 0]);
});

test('index.scope: a file that is forgotten while it is read for the first time, or while it waits, is not indexed', async (t) => {
  const { x, index, sends, forgets, rows } = await lab(t);
  const [work, home, later] = [x.p.thread(), x.p.thread('home'), x.p.thread('home')];
  await sends(work, GUESTS, 'guests.xlsx');
  await until('the file of the one space', () => index.whole.size === 1);
  const found = (word: string, space: string, thread: string): number =>
    index.find(word, { space, thread }).length;

  // The first reading for the other space ends after both of its files are forgotten; the second one waits for it.
  const trip = oneSheet([
    ['Place', 'Days'],
    ['Oslo', 2],
    ['Rom', 5],
  ]);
  let isHeld = false;
  let release = (): void => undefined;
  x.runner.after = () => {
    isHeld = true;
    return new Promise((resolve) => (release = resolve));
  };
  await sends(home, GUESTS, 'guests.xlsx');
  await until('the first reading', () => isHeld);
  await sends(work, trip, 'trip.xlsx');
  x.runner.after = () => Promise.resolve();
  await sends(later, trip, 'trip.xlsx');
  forgets(home);
  forgets(later);
  release();
  // They are read one after the other, so all that waited is over once this one is there.
  await sends(work, makePdf([[[50, 800, 'The museum is closed']]]), 'museum.pdf');
  await until('the last file', () => found('museum is closed', SPACE, work) === 1);
  assert.deepEqual([found('Ada', 'home', home), found('Oslo', 'home', later)], [0, 0]);
  assert.deepEqual(
    [found('Ada', SPACE, work), found('Oslo', SPACE, work)],
    [1, 1],
    'the other space keeps its own',
  );
  assert.ok(rows().every((r) => r['space'] === SPACE));
});

test('index.scope: a file that is forgotten in one message while it is read stays for another one of the same space', async (t) => {
  const { x, index, sends, forgets } = await lab(t);
  const [first, second] = [x.p.thread(), x.p.thread()];
  x.runner.after = async () => {
    x.runner.after = () => Promise.resolve();
    await sends(second, GUESTS, 'guests.xlsx');
    forgets(first);
  };
  await sends(first, GUESTS, 'guests.xlsx');
  await until('its entries', () => index.whole.size === 1);
  assert.equal(index.find('Ada', { space: SPACE, thread: second }).length, 1);
});
