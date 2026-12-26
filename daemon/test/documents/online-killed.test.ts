import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { documentsModule } from '../../src/documents/module.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import type { FakeGoogleDrive, FakeOneDrive, Stored } from '../support/fake-cloud.ts';
import { FakeExcel } from '../support/fake-excel.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { mayConnect, sameInternet } from '../support/mail-daemon.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { screen } from '../support/screen.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { connectOneDrive, connectSheets, oneDriveWorld, sheetsWorld } from '../support/sheets-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { set } from './support/orders.ts';
import { PlainRunner } from './support/runner.ts';
import { calls } from './support/talk.ts';
import { XLSX } from './support/workbooks-online.ts';

/** The daemon as a process, with a plain child in the place of the sandbox. */
const CHILD = join(import.meta.dirname, '../sheet-links/child.ts');
const PRICES = [
  ['Item', 'Price'],
  ['Tea', 4],
  ['Bread', 6],
];
const [ORDER, AGAIN] = ['Tea costs 5 from today.', 'It is not in there yet. Do it now.'];

/** What the bot reads of a call that was cut off, and what the owner is told on the strength of it. */
const DONE = /^done: (read_back|submitted)\. Now tell the owner that /;
/** The number by which it is undone went with the answer of the tool, so the owner hears where the file is as it was. */
const NO_UNDO =
  /undo is not possible here, and that the history of versions at the service has the file as it was$/;
const BESIDE = /a new file beside the old one, which is as it was, so there is nothing to undo$/;
const PART = /^only a part of it is there: .* tell the owner what is missing\. Now tell the owner that /;
const NOT_DONE = 'tool_failed: it was not done';
/** The run may go on before the look at the service is over. Then it says so, and claims nothing. */
const LOOKED_FOR = /^this has gone out, or was about to, and what came of it is being looked up\./;

/** Where it says how the end of an action is known. */
const refIn = (receipt: string): JsonObject => (JSON.parse(receipt) as { ref: JsonObject }).ref;
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** What came of each call, in the order of the calls. */
const resultsIn = (seen: Seen | undefined): string[] =>
  (seen?.blocks ?? [])
    .filter((b) => b.type === 'tool_result')
    .map((b) => {
      const { content } = JSON.parse(b.body) as { content: unknown };
      return typeof content === 'string' ? content : JSON.stringify(content);
    });

/** Reads the file and changes it, once for each time that the owner asks for it. */
const changes =
  ({ source, change = [set(['B2', { n: '5' }])] }: Pick<Place, 'source' | 'change'>) =>
  (seen: Seen): Turn => {
    const [described, ...edits] = resultsIn(seen);
    if (described === undefined) return calls('sheet', { op: 'describe', source });
    const orders = JSON.stringify(seen.blocks).includes(AGAIN) ? 2 : 1;
    if (edits.length < orders) {
      const [, baseTag = ''] = /"tag":"([0-9a-f]{64})"/.exec(described.replaceAll('\\', '')) ?? [];
      return calls('sheet', { op: 'edit', source, baseTag, changes: change });
    }
    const last = edits.at(-1) ?? '';
    if (LOOKED_FOR.test(last)) return says('I am looking whether it went in.');
    return says(last.startsWith(NOT_DONE) ? 'It was not done.' : 'Tea costs 5 now.');
  };

interface Place {
  source: JsonObject;
  /** What is changed, where that is not the price of tea. */
  change?: JsonObject[];
  /** What the bot has to tell the owner of taking it back. */
  back: RegExp;
  put(web: FixtureWeb): Promise<{
    connect: (d: WholeDaemon) => Promise<unknown>;
    /** How often something was written at the service, as that counts it, and whether all of it is right there. */
    written: () => { times: number; isRight: boolean };
  }>;
}
const BOOK = { id: 'book-of-prices', name: 'Prices.xlsx', type: XLSX, body: oneSheet(PRICES) };
/** Of the copies beside this file. The file itself stays as it is. */
const copiesIn =
  ({ files }: Pick<FakeGoogleDrive | FakeOneDrive, 'files'>, old: Stored) =>
  (): { times: number; isRight: boolean } => {
    const copies = files.filter((f) => f !== old);
    const isNamed = copies.every((f) => /^Prices \(edited .*\)\.xlsx$/.test(f.name));
    return { times: copies.length, isRight: isNamed && BOOK.body.equals(old.body) };
  };

const GOOGLE_SHEET: Place = {
  ...{ source: { fileId: 'prices-of-spring' }, back: NO_UNDO },
  put(web) {
    const world = sheetsWorld(web);
    const sheet = world.sheets.add({ id: 'prices-of-spring', name: 'Prices' });
    sheet.page('Data', PRICES);
    return Promise.resolve({
      connect: (d) => connectSheets(d, world),
      written: () => ({
        times: sheet.batches.length,
        isRight: sheet.at('B2') === 5 && sheet.at('B3') === 6,
      }),
    });
  },
};
const GOOGLE_BOOK: Place = {
  ...{ source: { fileId: BOOK.id }, back: BESIDE },
  put(web) {
    const world = sheetsWorld(web);
    const written = copiesIn(world.drive, world.drive.add(BOOK));
    return Promise.resolve({ connect: (d) => connectSheets(d, world), written });
  },
};
/** In the drive of an organisation, where Excel for the web is known to change workbooks as it is told. */
const EXCEL: Place = {
  ...{ source: { fileId: BOOK.id }, back: NO_UNDO },
  async put(web) {
    const world = oneDriveWorld(web);
    const excel = new FakeExcel(world.one);
    const book = await excel.of(world.one.add(BOOK));
    return {
      async connect(d) {
        const id = await connectOneDrive(d, world);
        d.host.port('cloudFiles').noteProof({ id, space: 'personal' }, 'holds');
      },
      written: () => ({
        times: book.batches,
        isRight: book.at('B2') === 5 && book.at('B3') === 6 && world.one.files.length === 1,
      }),
    };
  },
};
/** The same, where Excel takes the first request of the edit and says no to the second. */
const EXCEL_IN_PART: Place = {
  ...{ source: { fileId: BOOK.id }, back: NO_UNDO },
  change: [set(['B2', { n: '5' }]), { ...set(['B3', { n: '7' }]), sheet: 'Other' }],
  async put(web) {
    const world = oneDriveWorld(web);
    const excel = new FakeExcel(world.one);
    excel.refuses = (n) => (n === 2 ? 400 : null);
    const sheets = ['Data', 'Other'].map((name) => ({ name, rows: PRICES }));
    const book = await excel.of(world.one.add({ ...BOOK, body: makeBook({ sheets }) }));
    return {
      async connect(d) {
        const id = await connectOneDrive(d, world);
        d.host.port('cloudFiles').noteProof({ id, space: 'personal' }, 'holds');
      },
      // Nobody promises which sheet comes first.
      written: () => ({
        times: book.batches,
        isRight: (book.at('B2') === 5) !== (book.at('B3', 'Other') === 7),
      }),
    };
  },
};
/** In a OneDrive of one person, where a changed copy is all that can be made. */
const ONEDRIVE_BOOK: Place = {
  ...{ source: { fileId: BOOK.id }, back: BESIDE },
  put(web) {
    const world = oneDriveWorld(web);
    const written = copiesIn(world.one, world.one.add(BOOK));
    return Promise.resolve({ connect: (d) => connectOneDrive(d, world), written });
  },
};

/** The daemon dies at this point of the order, and another one opens the same data. */
async function killedAt(t: TestContext, point: string, place: Place) {
  const web = await startFixtureWeb(t);
  const { connect, written } = await place.put(web);
  const d = await wholeDaemon(t, changes(place), {
    ...{ web, rules: mayConnect },
    swap: (m, folder) =>
      m.name === 'documents'
        ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
        : m,
  });
  await connect(d);
  const { phone } = d;
  const thread = await d.thread();
  await phone.snapshot();
  const see = screen(phone);
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder);
  const env = sameInternet(web, folder);

  phone.drop();
  const first = await d.asProcess({ ...env, XINU_FAULT: `${point}:1` }, CHILD);
  const runId = textAt(await phone.send(thread, ORDER), 'runId');
  const isOver = d.settled(runId).catch(() => first.ended);
  assert.deepEqual(
    await Promise.race([first.ended, isOver]),
    { code: null, signal: 'SIGKILL' },
    'it ends where it was told to',
  );
  const atDeath = written();

  phone.drop();
  const second = await d.asProcess(env, CHILD);
  assert.equal(await d.settled(runId), 'succeeded', second.lines().slice(-8).join('\n'));
  /** How each action ended, by what the phone was told of it. */
  const ends = (): string[] => {
    const last = new Map<string, string>();
    for (const { type, payload } of phone.applied() as unknown as { type: string; payload: JsonObject }[])
      if (type === 'action.state') last.set(textAt(payload, 'actionId'), textAt(payload, 'state'));
    return [...last.values()];
  };
  const OVER = ['confirmed', 'failed'];
  await see.shows('what became of it', () => ends().length > 0 && ends().every((s) => OVER.includes(s)));
  return {
    ...{ d, thread, see, atDeath, ends, written },
    /** What the bot has read of its edits. */
    told: () => resultsIn(d.script.seen.at(-1)).slice(1),
    /** Ends the daemon, which keeps its data to itself until then. */
    async rows() {
      second.child.kill('SIGTERM');
      assert.deepEqual(await second.ended, { code: 0, signal: null }, second.lines().slice(-8).join('\n'));
      return d.rows('SELECT state FROM doc_edits WHERE online IS NOT NULL').map((r) => r['state']);
    },
  };
}
/** Nobody was asked anything, and no card says that something is not known. */
const isQuiet = (see: ReturnType<typeof screen>): void =>
  assert.deepEqual([see.cards('approval'), see.cards('notice', 'outcome_unknown')], [[], []]);

for (const [point, service, place] of [
  ['online_after_row', 'Google', GOOGLE_SHEET],
  ['online_after_row', 'Microsoft', EXCEL],
  ['online_copy_after_row', 'Google', GOOGLE_BOOK],
  ['online_copy_after_row', 'Microsoft', ONEDRIVE_BOOK],
] as const)
  test(`online.killed: at ${point} (${service}) nothing has gone out; the owner hears that, and one more word does it once`, async (t) => {
    const x = await killedAt(t, point, place);
    assert.deepEqual([x.atDeath.times, x.written().times, x.ends()], [0, 0, ['failed']]);
    const [told = '', ...more] = x.told();
    assert.deepEqual(more, [], 'the edit is not made again by itself');
    assert.ok(told.startsWith(NOT_DONE) || LOOKED_FOR.test(told), told);

    assert.equal(await x.d.ask(x.thread, AGAIN), 'succeeded');
    assert.deepEqual([x.written(), x.ends()], [{ times: 1, isRight: true }, ['failed', 'confirmed']]);
    isQuiet(x.see);
    assert.deepEqual(await x.rows(), ['settled'], 'of the first one there is nothing left');
  });

test('online.killed: of an edit that was done in part, the next daemon says that it is only a part', async (t) => {
  const x = await killedAt(t, 'online_before_end', EXCEL_IN_PART);
  assert.deepEqual([x.atDeath, x.written()], [{ times: 1, isRight: true }, x.atDeath]);
  assert.deepEqual(x.ends(), ['confirmed']);
  const [told = '', ...more] = x.told();
  assert.deepEqual(more, []);
  assert.ok(PART.test(told) || LOOKED_FOR.test(told), told);
  assert.match(told, NO_UNDO);
  assert.deepEqual(await x.rows(), ['settled']);
  const [receipt] = x.d.rows("SELECT receipt FROM actions WHERE state = 'confirmed'");
  assert.equal(refIn(textAt(receipt as JsonObject, 'receipt'))['part'], true);
});

for (const [point, service, place] of [
  ['online_sent', 'Google', GOOGLE_SHEET],
  ['online_sent', 'Microsoft', EXCEL],
  ['online_before_end', 'Google', GOOGLE_SHEET],
  ['online_before_end', 'Microsoft', EXCEL],
  ['online_copy_sent', 'Google', GOOGLE_BOOK],
  ['online_copy_sent', 'Microsoft', ONEDRIVE_BOOK],
] as const)
  test(`online.killed: at ${point} (${service}) it is at the service; the next daemon finds it there and sends nothing again`, async (t) => {
    const x = await killedAt(t, point, place);
    assert.deepEqual(x.atDeath, { times: 1, isRight: true });
    assert.deepEqual([x.written(), x.ends()], [{ times: 1, isRight: true }, ['confirmed']]);
    const [told = '', ...more] = x.told();
    assert.deepEqual(more, []);
    assert.ok(DONE.test(told) || LOOKED_FOR.test(told), told);
    assert.match(told, place.back);
    isQuiet(x.see);
    assert.deepEqual(await x.rows(), ['settled']);
  });
