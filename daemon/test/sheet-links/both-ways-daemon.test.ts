import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls } from '../documents/support/talk.ts';
import { ownerRoot } from '../support/folders.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { openFolder } from '../support/open-folder.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { connectSheets, sheetsWorld } from '../support/sheets-daemon.ts';
import { beginNow } from '../support/triggers-now.ts';
import { type TrackerDay, trackerDay } from '../trackers/support/day.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const CHILD = join(import.meta.dirname, 'child.ts');
const SOON_MS = 60_000;
/** The parts of a daemon begin one after another in its first minute. */
const LATE_MS = 150_000;
/** Lines that a careless writer would change: quotes, a blank at the end, a column that no field has. */
const sheet = (changes: Record<number, string> = {}): string =>
  [
    'Company,Contact,Stage,Next step,Mine',
    ...Array.from(
      { length: 6 },
      (_, i) => changes[i + 1] ?? `Firm ${i + 1},"Person, ${i + 1}",lead,Call,  x${i + 1} `,
    ),
    '',
  ].join('\n');
const turns = (source: unknown): Turn[] => [
  calls('tracker', { op: 'fill', collection: 'pipeline', source } as JsonObject),
  says('They are in.'),
  calls('tracker', { op: 'link', collection: 'pipeline' }),
  says('It goes both ways now.'),
];

/** The owner changes one row of the tracker by hand. */
async function edits(d: TrackerDay, firm: string, values: JsonObject): Promise<void> {
  const row = (await d.page('pipeline')).rows.find((r) => r.data['firm'] === firm) ?? assert.fail(firm);
  const op = { type: 'upsert', recordId: row.id, rev: row.rev, values };
  await d.phone.change('POST', '/trackers/personal/pipeline/records', { op });
}
const valueOf = async (d: TrackerDay, firm: string, field: string): Promise<unknown> =>
  (await d.page('pipeline')).rows.find((r) => r.data['firm'] === firm)?.data[field];
/** The row holds this, as the database has it. */
const holds = (d: TrackerDay, firm: string, field: string, value: string): Promise<void> =>
  until(
    `${field} of ${firm} is ${value}`,
    () =>
      d.rows(
        `SELECT 1 FROM records WHERE data ->> '$.firm' = ? AND data ->> '$.${field}' = ?`,
        ...[firm, value],
      ).length > 0,
    SOON_MS,
  );
/** What to read when nothing came into the sheet: the link, its edits, its steps and whatever went wrong. */
const state = (d: TrackerDay): string =>
  [
    ...['SELECT * FROM sheet_links', 'SELECT kind, state, path FROM doc_edits'],
    'SELECT state, reason FROM occurrences ORDER BY id DESC LIMIT 5',
  ]
    .map((sql) => JSON.stringify(d.rows(sql)))
    .concat(d.lines.filter((line) => !line.includes('"level":"info"')).slice(-8))
    .join('\n');
/** The step after an edit has found what the edit has written, so that both sides know the same. */
const isEven = (d: TrackerDay, firm: string, field: string, value: string): Promise<void> =>
  until(
    `the sheet is known to hold ${value}`,
    () =>
      d.rows(
        `SELECT 1 FROM sheet_base b JOIN records r ON r.id = b.record_id
         WHERE r.data ->> '$.firm' = ? AND b.data ->> '$.${field}' = ?`,
        ...[firm, value],
      ).length > 0,
    SOON_MS,
  );

async function inFolder(t: TestContext) {
  const folder = join(ownerRoot(t), 'orchard');
  mkdirSync(folder);
  const file = join(folder, 'pipeline.csv');
  const writes = (text: string): void => {
    writeFileSync(file, text);
    // One that was written this moment is left for some seconds.
    const earlier = new Date(Date.now() - 60_000);
    utimesSync(file, earlier, earlier);
  };
  writes(sheet());
  const d = await trackerDay(t, turns(file));
  assert.equal(await d.host.need('sheet-links'), 'ready');
  d.tracker('pipeline');
  await openFolder(d, folder);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Put my list into the pipeline.'), 'succeeded');
  assert.equal(d.told()['written'], 6, JSON.stringify(d.told()));
  assert.equal(await d.ask(thread, 'Keep it in step with the sheet, both ways.'), 'succeeded');
  assert.match(d.told()['goes'] as string, /^Both ways\./);
  await until('the first look', () => d.rows('SELECT 1 FROM sheet_base').length === 6, SOON_MS);
  return { d, folder, writes, read: () => readFileSync(file, 'utf8') };
}

test('daemon.both_ways: a value changed in the tracker lands in its cell and nowhere else, and Undo in the sheet comes back', async (t) => {
  const { d, folder, writes, read } = await inFolder(t);
  const asked = d.script.seen.length;
  await edits(d, 'Firm 3', { next_step: 'Send the deck, then call' });
  const first = sheet({ 3: 'Firm 3,"Person, 3",lead,"Send the deck, then call",  x3 ' });
  await until('the cell', () => read() === first, SOON_MS).catch((e: unknown) => {
    assert.equal(read(), first, `${String(e)} ${state(d)}`);
  });
  // The two have changed places, and then the one of before goes.
  const isAlone = (): boolean => readdirSync(folder).join() === 'pipeline.csv';
  await until('no copy lies beside it', isAlone, SOON_MS);
  await isEven(d, 'Firm 3', 'next_step', 'Send the deck, then call');
  assert.equal(
    d.rows('SELECT 1 FROM doc_edits').length,
    1,
    'what it wrote is no change of the sheet to be written again',
  );

  // Both were changed: the sheet wins, and its other lines stay as they are.
  const lock = join(folder, '.~lock.pipeline.csv#');
  writeFileSync(lock, '');
  await edits(d, 'Firm 5', { next_step: 'Mine' });
  await edits(d, 'Firm 6', { stage: 'meeting' });
  const theirs = first.replace('Firm 5,"Person, 5",lead,Call', 'Firm 5,"Person, 5",lead,Theirs');
  writes(theirs);
  await holds(d, 'Firm 5', 'next_step', 'Theirs');
  // Each step that has begun is over before the app lets go of the file, so both values go out as one edit.
  const steps = (): { all: number; open: number } => {
    const states = d.rows('SELECT state FROM occurrences').map((r) => String(r['state']));
    return { all: states.length, open: states.filter((s) => s === 'due' || s === 'running').length };
  };
  await until('the end of the steps', () => steps().open === 0, SOON_MS);
  const { all } = steps();
  await edits(d, 'Firm 1', { next_step: 'Wait' });
  await until('one more step', () => steps().all > all && steps().open === 0, SOON_MS);
  assert.equal(read(), theirs, 'a file that is open in an app is left alone');
  rmSync(lock);
  const last = theirs
    .replace('Firm 6,"Person, 6",lead', 'Firm 6,"Person, 6",meeting')
    .replace('Firm 1,"Person, 1",lead,Call', 'Firm 1,"Person, 1",lead,Wait');
  await until('both cells', () => read() === last, LATE_MS);
  assert.equal(d.rows('SELECT 1 FROM doc_edits').length, 2, 'both in one edit');
  await isEven(d, 'Firm 1', 'next_step', 'Wait');

  // The Undo of the edit is that of every file that a bot has changed. The tracker follows the sheet back.
  await d.taps(d.notice('files_changed').id, 'undo');
  await until('the version before', () => read() === theirs, SOON_MS).catch((e: unknown) => {
    const kept = JSON.stringify(d.rows('SELECT id, run_id, state, why FROM kept_files'));
    assert.equal(read(), theirs, `${String(e)} ${kept} ${state(d)}`);
  });
  await holds(d, 'Firm 1', 'next_step', 'Call');
  await holds(d, 'Firm 6', 'stage', 'lead');
  assert.equal(await valueOf(d, 'Firm 5', 'next_step'), 'Theirs');
  assert.equal(read(), theirs, 'what was taken back is not written once more');

  assert.equal(d.script.seen.length, asked, 'no request to a model for any of it');
  assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'approval'").length, 0, 'nobody was asked');
  assert.doesNotMatch(
    d.lines.join(''),
    /Firm 3|Send the deck|pipeline\.csv/,
    'the log holds no value and no name',
  );
});

test('daemon.both_ways_killed: a daemon that dies after it wrote into the sheet writes it once, and both agree', async (t) => {
  const { d, read } = await inFolder(t);
  d.phone.drop();
  const first = await d.asProcess({ XINU_FAULT: 'doc_written:1' }, CHILD);
  await beginNow(d.phone);
  // The part that writes into the sheet has not begun yet, and finds this out as it does.
  await edits(d, 'Firm 2', { next_step: 'Visit' });
  let end: Awaited<typeof first.ended> | null = null;
  void first.ended.then((e) => {
    end = e;
  });
  await until('its end', () => end !== null, LATE_MS).catch((e: unknown) => {
    first.child.kill('SIGKILL');
    assert.fail(`${String(e)} ${state(d)}\n${first.lines().slice(-20).join('\n')}`);
  });
  assert.deepEqual(end, { code: null, signal: 'SIGKILL' }, 'it ended where it was told to');
  const once = sheet({ 2: 'Firm 2,"Person, 2",lead,Visit,  x2 ' });
  assert.equal(read(), once);
  const second = await d.asProcess({}, CHILD);
  await beginNow(d.phone);
  await edits(d, 'Firm 4', { next_step: 'Write' });
  const both = once.replace('Firm 4,"Person, 4",lead,Call', 'Firm 4,"Person, 4",lead,Write');
  await until('the next cell', () => read() === both, LATE_MS);
  second.child.kill('SIGTERM');
  assert.equal((await second.ended).code, 0);
  assert.equal(d.rows('SELECT 1 FROM doc_edits').length, 2, 'each was written once');
});

test('daemon.both_ways_online: the cell of a sheet at a service is changed and no other, as one edit with its Undo', async (t) => {
  const web = await startFixtureWeb(t);
  const world = sheetsWorld(web);
  const online = world.sheets.add({ id: 'orchard-pipeline', name: 'Orchard pipeline' });
  const rows = Array.from({ length: 6 }, (_, i) => [`Firm ${i + 1}`, `Person ${i + 1}`, 'lead', 'Call']);
  online.page('Firms', [['Company', 'Contact', 'Stage', 'Next step'], ...rows]);
  const d = await trackerDay(t, turns({ fileId: 'orchard-pipeline' }), {
    ...{ web, rules: mayConnect, asksEveryMs: 2_000 },
  });
  for (const part of ['connections', 'cloud-files', 'sheet-links'])
    assert.equal(await d.host.need(part), 'ready', part);
  d.tracker('pipeline');
  await connectSheets(d, world);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Put my orchard sheet into the pipeline.'), 'succeeded');
  assert.equal(d.told()['written'], 6, JSON.stringify(d.told()));
  assert.equal(await d.ask(thread, 'Keep it in step, both ways.'), 'succeeded');
  await until('the first look', () => d.rows('SELECT 1 FROM sheet_base').length === 6, SOON_MS);
  const asked = d.script.seen.length;
  const before = structuredClone(online.pages[0]?.rows ?? []);

  await edits(d, 'Firm 3', { next_step: 'Send the deck' });
  await until('the cell', () => online.at('D4') === 'Send the deck', SOON_MS).catch((e: unknown) =>
    assert.fail(`${String(e)} ${state(d)}`),
  );
  const values = (all: typeof before) => all.map((r) => r.map((c) => c.v));
  const expected = values(before);
  expected[3] = ['Firm 3', 'Person 3', 'lead', 'Send the deck'];
  assert.deepEqual(values(online.pages[0]?.rows ?? []), expected);
  assert.equal(online.batches.length, 1);
  online.file.changed = new Date(Date.now() + 60_000).toISOString();
  await isEven(d, 'Firm 3', 'next_step', 'Send the deck');
  assert.equal(online.batches.length, 1, 'it is written once');
  const [edit, ...others] = d.rows('SELECT state, online FROM doc_edits');
  assert.deepEqual([edit?.['state'], others], ['settled', []]);

  // As soon as somebody else can open the sheet, nothing goes into it.
  online.file.others = [{ role: 'reader', kind: 'user', email: 'dana@example.com' }];
  await edits(d, 'Firm 5', { next_step: 'Private words' });
  const link = () => ({ ...d.rows('SELECT state, why FROM sheet_links')[0] });
  await until('the end of the following', () => link()['state'] === 'held', SOON_MS);
  assert.deepEqual(link(), { state: 'held', why: 'shared' });
  assert.equal(online.at('D6'), 'Call');
  assert.equal(online.batches.length, 1);
  assert.equal(d.script.seen.length, asked, 'no request to a model for any of it');
  assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'approval'").length, 0, 'nobody was asked');
});
