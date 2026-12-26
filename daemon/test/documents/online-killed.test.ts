import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { documentsModule } from '../../src/documents/module.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { oneSheet } from '../fixtures/workbooks/book.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { mayConnect, sameInternet } from '../support/mail-daemon.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { screen } from '../support/screen.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type SheetsWorld, connectSheets, sheetsWorld } from '../support/sheets-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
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
const DONE = /^done: (read_back|submitted)$/;
const NOT_DONE = 'tool_failed: it was not done';
/** The run may go on before the look at the service is over. Then it says so, and claims nothing. */
const LOOKED_FOR = /^this has gone out, or was about to, and what came of it is being looked up\./;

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
  (source: JsonObject) =>
  (seen: Seen): Turn => {
    const [described, ...edits] = resultsIn(seen);
    if (described === undefined) return calls('sheet', { op: 'describe', source });
    const orders = JSON.stringify(seen.blocks).includes(AGAIN) ? 2 : 1;
    if (edits.length < orders) {
      const [, baseTag = ''] = /"tag":"([0-9a-f]{64})"/.exec(described.replaceAll('\\', '')) ?? [];
      return calls('sheet', { op: 'edit', source, baseTag, changes: [set(['B2', { n: '5' }])] });
    }
    const last = edits.at(-1) ?? '';
    if (LOOKED_FOR.test(last)) return says('I am looking whether it went in.');
    return says(last.startsWith(NOT_DONE) ? 'It was not done.' : 'Tea costs 5 now.');
  };

interface Place {
  source: JsonObject;
  /** Gives how often something was written at Google, as Google counts it, and whether all of it is right there. */
  put(w: SheetsWorld): () => { times: number; isRight: boolean };
}
const SHEET: Place = {
  source: { fileId: 'prices-of-spring' },
  put({ sheets }) {
    const sheet = sheets.add({ id: 'prices-of-spring', name: 'Prices' });
    sheet.page('Data', PRICES);
    return () => ({ times: sheet.batches.length, isRight: sheet.at('B2') === 5 && sheet.at('B3') === 6 });
  },
};
/** An Excel file at Google, of which a changed copy is put beside it. */
const BOOK: Place = {
  source: { fileId: 'book-of-prices' },
  put({ drive }) {
    const body = oneSheet(PRICES);
    const old = drive.add({ id: 'book-of-prices', name: 'Prices.xlsx', type: XLSX, body });
    return () => {
      const copies = drive.files.filter((f) => f !== old);
      const isNamed = copies.every((f) => /^Prices \(edited .*\)\.xlsx$/.test(f.name));
      return { times: copies.length, isRight: isNamed && body.equals(old.body) };
    };
  },
};

/** The daemon dies at this point of the order, and another one opens the same data. */
async function killedAt(t: TestContext, point: string, place: Place) {
  const web = await startFixtureWeb(t);
  const world = sheetsWorld(web);
  const written = place.put(world);
  const d = await wholeDaemon(t, changes(place.source), {
    ...{ web, rules: mayConnect },
    swap: (m, folder) =>
      m.name === 'documents'
        ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
        : m,
  });
  await connectSheets(d, world);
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

for (const [point, place] of [
  ['online_after_row', SHEET],
  ['online_copy_after_row', BOOK],
] as const)
  test(`online.killed: at ${point} nothing has gone out; the owner hears that, and one more word does it once`, async (t) => {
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

for (const [point, place] of [
  ['online_sent', SHEET],
  ['online_before_end', SHEET],
  ['online_copy_sent', BOOK],
] as const)
  test(`online.killed: at ${point} it is at the service; the next daemon finds it there and sends nothing again`, async (t) => {
    const x = await killedAt(t, point, place);
    assert.deepEqual(x.atDeath, { times: 1, isRight: true });
    assert.deepEqual([x.written(), x.ends()], [{ times: 1, isRight: true }, ['confirmed']]);
    const [told = '', ...more] = x.told();
    assert.deepEqual(more, []);
    assert.ok(DONE.test(told) || LOOKED_FOR.test(told), told);
    isQuiet(x.see);
    assert.deepEqual(await x.rows(), ['settled']);
  });
