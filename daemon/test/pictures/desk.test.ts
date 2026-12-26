import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import { MAX_LOAD } from '../../src/engine/disk.ts';
import { XinuError } from '../../src/errors.ts';
import { idMaker } from '../../src/ids.ts';
import { PictureDesk } from '../../src/pictures/desk.ts';
import { PictureRows } from '../../src/pictures/rows.ts';
import { readScan } from '../../src/pictures/scan.ts';
import { judge } from '../../src/pictures/secrets.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { openOf } from '../../src/store/index.ts';
import { settle } from '../support/fake-clock.ts';
import { NO_LABELS, tempStore } from '../support/temp-store.ts';
import { Eyes, type Shown } from './support/eyes.ts';

function lab(t: TestContext) {
  const s = tempStore(t);
  const eyes = new Eyes();
  eyes.folder = s.dir.blobs;
  let load = 0;
  const { clock } = s;
  const parts = { clock, store: () => s.store, blobs: () => s.blobs };
  const redactor = new PatternRedactor();
  const rows = new PictureRows({ ...parts, newId: idMaker(clock), judge: (text) => judge(text, redactor) });
  const desk = new PictureDesk({
    ...{ ...parts, rows, folder: s.dir.blobs, log: () => s.log, redactor: () => redactor },
    helper: () => ({
      call: async (method, params) => {
        const answer = eyes.fixtures[method];
        assert.ok(typeof answer === 'function');
        const got = (await answer(params as unknown as Json)) as { error?: 'invalid_file' };
        if (got.error !== undefined) throw new XinuError(got.error, 'as the fixture says');
        return got as never;
      },
    }),
    probe: () => ({ sample: () => Promise.resolve({ loadPerCore: load, freeDiskBytes: 1e12 }) }),
  });
  const put = async (bytes: Buffer): Promise<void> => {
    const about = { mediaType: 'image/png', origin: 'owner', labels: NO_LABELS, maxBytes: 1e6 } as const;
    await s.blobs.put(
      (async function* () {
        yield await Promise.resolve(bytes);
      })(),
      about,
    );
  };
  const picture = async (text = ''): Promise<string> => {
    const { bytes, blob } = eyes.picture({ text });
    await put(bytes);
    return blob;
  };
  return { s, eyes, desk, rows, clock, picture, put, busy: (n: number) => (load = n) };
}

test('scan.late: who waits hears that it is not done in time, and the reading goes on and is there the next time', async (t) => {
  const { eyes, desk, rows, clock, picture } = lab(t);
  const go = Promise.withResolvers<void>();
  eyes.before = () => go.promise;
  const blob = await picture('LATE');
  const waiting = desk.within(5_000, blob, 0, 'words');
  await clock.advance(5_000);
  assert.equal(await waiting, null);
  assert.equal(rows.note(blob), null);
  go.resolve();
  assert.equal((await desk.make(blob, 0, 'words')).text, 'LATE');
  assert.equal(rows.note(blob)?.text, 'LATE');
  assert.equal(eyes.calls.length, 1);
});

test('pictures.careful: what the quick reader alone has seen is no reading: there is no copy, and it is read again', async (t) => {
  const { s, eyes, desk, rows, put } = lab(t);
  const shown = { text: 'HARB0UR', careful: false };
  const { bytes, blob } = eyes.picture(shown);
  await put(bytes);
  assert.deepEqual([(await desk.make(blob)).careful, rows.note(blob)?.copy], [false, undefined]);
  assert.deepEqual([(await desk.make(blob)).careful, eyes.calls.length], [false, 2], 'nothing is drawn');
  Object.assign(shown, { text: 'HARBOUR', careful: true });
  const note = await desk.make(blob);
  assert.deepEqual([note.careful, note.text, note.copy === undefined], [true, 'HARBOUR', false]);
  assert.equal(eyes.calls.length, 4);
  await desk.make(blob);
  assert.equal(eyes.calls.length, 4, 'now it is done');
  assert.equal(s.store.readTx((r) => r.prepare('SELECT blob FROM blob_notes').all()).length, 1);
});

test('pictures.again: a failure that may be over the next time is not kept', async (t) => {
  const { eyes, desk, rows, put } = lab(t);
  const shown: Shown = { error: 'tool_failed' };
  const { bytes, blob } = eyes.picture(shown);
  await put(bytes);
  await assert.rejects(desk.make(blob), { code: 'tool_failed' });
  assert.equal(rows.note(blob), null);
  delete shown.error;
  assert.notEqual((await desk.make(blob)).copy, undefined);
});

test('pictures.judged: a verdict of an older check is reached again, and a copy that it let through goes', async (t) => {
  const { s, desk, rows, picture } = lab(t);
  const [plain, card] = [await picture('A door'), await picture('A window')];
  const copy = (await desk.make(card)).copy?.blob ?? assert.fail();
  await desk.make(plain);
  // What an older check has let through.
  s.store.tx((tx) => tx.prepare("UPDATE blob_notes SET judged_by = 'old'").run());
  s.store.tx((tx) => {
    openOf(tx)
      .db.prepare('UPDATE blob_notes SET text = ? WHERE blob = ?')
      .run(['ACME BANK\n4111  1111  1111  1111', card]);
  });
  const isThere = (): boolean => existsSync(join(s.dir.blobs, copy));
  assert.deepEqual(rows.note(card)?.hides, ['card_number'], 'before the upkeep has come to it');
  assert.equal(rows.note(card)?.copy, undefined);
  assert.equal(isThere(), true);
  assert.deepEqual(rows.judgeAgain(), [card]);
  assert.equal(isThere(), false);
  assert.doesNotMatch(
    JSON.stringify(s.store.readTx((r) => r.prepare('SELECT * FROM blob_notes').all())),
    /4111|old/,
  );
  assert.notEqual(rows.note(plain)?.copy, undefined);
  assert.deepEqual(rows.judgeAgain(), []);
});

test('pictures.load: nothing is drawn while the Mac has more to do than it can, and nobody waits for that', async (t) => {
  const { eyes, desk, clock, picture, busy } = lab(t);
  busy(MAX_LOAD);
  const blob = await picture();
  const waiting = desk.within(90_000, blob);
  await clock.advance(30_000);
  assert.equal(await waiting, null, 'thirty seconds are enough to know that it does not begin');
  assert.deepEqual(eyes.calls, []);
  busy(0);
  await clock.advance(5_000);
  assert.notEqual((await desk.make(blob)).copy, undefined);
  assert.equal(clock.waiting, 0);
});

test('pictures.order: one at a time, and what somebody waits for before the pages of a long scan', async (t) => {
  const { eyes, desk, picture } = lab(t);
  const blobs = [await picture(), await picture(), await picture(), await picture()];
  let most = 0;
  let now = 0;
  eyes.before = async () => {
    most = Math.max(most, ++now);
    await settle();
    now -= 1;
  };
  const [a = '', b = '', c = '', d = ''] = blobs;
  await Promise.all([
    desk.make(a, 0, 'words', false),
    desk.make(b, 0, 'words', false),
    desk.make(c, 0, 'words', false),
    desk.make(d, 0, 'words', true),
  ]);
  assert.equal(most, 1);
  assert.deepEqual(
    eyes.calls,
    [a, d, b, c].map((x) => `text ${x.slice(0, 6)} 0`),
  );
});

test('pictures.takeover: a copy that is not what Xinu Host has named, or that is a link, becomes nothing', async (t) => {
  const { s, eyes, desk, rows, picture } = lab(t);
  const blob = await picture();
  const { 'media.convert': real } = eyes.fixtures;
  assert.ok(typeof real === 'function');
  eyes.fixtures['media.convert'] = async (params) => ({
    ...((await real(params)) as object),
    blob: 'a'.repeat(64),
  });
  await assert.rejects(desk.make(blob));
  assert.equal(rows.note(blob), null);
  await symlink('/etc/hosts', join(s.dir.blobs, `.up-media-${'a'.repeat(64)}`));
  await assert.rejects(desk.make(blob), { code: 'ELOOP' });
  assert.equal(existsSync(join(s.dir.blobs, `.up-media-${'a'.repeat(64)}`)), false);
  assert.equal(rows.note(blob), null);
});

test('pictures.bounds: of a scan of 101 pages a hundred are read, and the last one is named', async (t) => {
  const { eyes, desk, rows, put } = lab(t);
  const bytes = Buffer.from('%PDF-1.7 a long one');
  const words = { text: 'three words here' };
  const blob = eyes.knows(bytes, Array<typeof words>(101).fill(words));
  await put(bytes);
  const told: string[] = [];
  const done = await readScan(
    { desk, rows },
    {
      ...{ blob, bare: null, signal: new AbortController().signal, left: () => 60_000 },
      at: { threadId: 'thr_none', space: 'work', runId: 'run_none' },
      progress: (line) => void told.push(line),
      look: () => assert.fail('no page is empty'),
      keep: () => assert.fail('no page is empty'),
    },
  );
  assert.deepEqual([done.total, done.read.length, eyes.calls.length], [101, 100, 100]);
  assert.deepEqual(done.unread, [
    { pages: '101', why: 'only 100 pages of one file are read. Ask for a page by its number' },
  ]);
  assert.equal(told.length, 9, 'after every ten pages it says how far it is');
});

/** Nothing else of the daemon gets a turn while such a list is gone through, the stop of the owner neither (BR8-39). */
test('pictures.bounds: a file that says it has a hundred thousand pages costs no more than its first hundred', async (t) => {
  const { eyes, desk, rows, put } = lab(t);
  const bytes = Buffer.from('%PDF-1.7 a very long one');
  const words = { text: 'three words here' };
  const blob = eyes.knows(bytes, Array<typeof words>(100_000).fill(words));
  await put(bytes);
  const scan = (bare: { pages: number[]; total: number } | null, signal = new AbortController().signal) =>
    readScan(
      { desk, rows },
      {
        ...{ blob, bare, signal, left: () => 60_000, progress: () => undefined },
        at: { threadId: 'thr_none', space: 'work', runId: 'run_none' },
        look: () => assert.fail('no page is empty'),
        keep: () => assert.fail('no page is empty'),
      },
    );
  // With the list of the reader of documents: a short one first, as each copy of it is counted.
  let copies = 0;
  const pages = Array.from({ length: 300 }, (_, i) => i + 1);
  const slice = pages.slice.bind(pages);
  pages.slice = (...part) => {
    copies += 1;
    return slice(...part);
  };
  const short = await scan({ pages, total: 300 });
  assert.ok(copies <= 2, `the list was copied ${copies} times`);
  assert.equal(short.unread[0]?.pages, '101 to 300');
  // And without one: the file itself says how many there are.
  const done = await scan(null);
  assert.deepEqual([done.total, done.read.length], [100_000, 100]);
  assert.deepEqual(
    done.unread.map((u) => u.pages),
    ['101 to 100000'],
  );
  const stopped = await scan({ pages, total: 300 }, AbortSignal.abort());
  assert.deepEqual(
    stopped.unread.map((u) => u.pages),
    ['1 to 100', '101 to 300'],
  );
});
