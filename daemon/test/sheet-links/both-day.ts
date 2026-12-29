import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls } from '../documents/support/talk.ts';
import { ownerRoot } from '../support/folders.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { openFolder } from '../support/open-folder.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { connectSheets, sheetsWorld } from '../support/sheets-daemon.ts';
import { type TrackerDay, trackerDay } from '../trackers/support/day.ts';

// A tracker and the sheet that it goes into both ways with, in the whole daemon.

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const CHILD = join(import.meta.dirname, 'child.ts');
export const SOON_MS = 60_000;
/** The parts of a daemon begin one after another in its first minute. */
export const LATE_MS = 150_000;
/** Lines that a careless writer would change: quotes, a blank at the end, a column that no field has. */
export const sheet = (changes: Record<number, string> = {}): string =>
  [
    'Company,Contact,Stage,Next step,Mine',
    ...Array.from(
      { length: 6 },
      (_, i) => changes[i + 1] ?? `Firm ${i + 1},"Person, ${i + 1}",lead,Call,  x${i + 1} `,
    ),
    '',
  ].join('\n');
const IN_FOLDER = 'Keep it in step with the sheet, both ways.';
const ONLINE = 'Keep it in step, both ways.';
const turns = (source: unknown, said: string): Turn[] => [
  calls('tracker', { op: 'fill', collection: 'pipeline', source } as JsonObject),
  says('They are in.'),
  calls('tracker', { op: 'link', collection: 'pipeline', goes: 'both', said }),
  says('It goes both ways now.'),
];

/** The owner changes one row of the tracker by hand. */
export async function edits(d: TrackerDay, firm: string, values: JsonObject): Promise<void> {
  const row = (await d.page('pipeline')).rows.find((r) => r.data['firm'] === firm) ?? assert.fail(firm);
  const op = { type: 'upsert', recordId: row.id, rev: row.rev, values };
  await d.phone.change('POST', '/trackers/personal/pipeline/records', { op });
}
export const valueOf = async (d: TrackerDay, firm: string, field: string): Promise<unknown> =>
  (await d.page('pipeline')).rows.find((r) => r.data['firm'] === firm)?.data[field];
/** The row holds this, as the database has it. */
export const holds = (d: TrackerDay, firm: string, field: string, value: string): Promise<void> =>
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
export const state = (d: TrackerDay): string =>
  [
    ...['SELECT * FROM sheet_links', 'SELECT kind, state, path FROM doc_edits'],
    "SELECT body ->> 'text' AS text FROM cards WHERE state = 'open' AND body ->> 'code' GLOB 'sheet_*'",
    'SELECT state, reason FROM occurrences ORDER BY id DESC LIMIT 5',
  ]
    .map((sql) => JSON.stringify(d.rows(sql)))
    .concat(d.lines.filter((line) => !line.includes('"level":"info"')).slice(-8))
    .join('\n');
/** The step after an edit has found what the edit has written, so that both sides know the same. */
export const isEven = (d: TrackerDay, firm: string, field: string, value: string): Promise<void> =>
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

/** `more`: what the model answers after the talk about the list. */
export async function inFolder(
  t: TestContext,
  { lines = sheet(), more }: { lines?: string; more?: (seen: Seen) => Turn } = {},
) {
  const folder = join(ownerRoot(t), 'orchard');
  mkdirSync(folder);
  const file = join(folder, 'pipeline.csv');
  const writes = (text: string): void => {
    writeFileSync(file, text);
    // One that was written this moment is left for some seconds.
    const earlier = new Date(Date.now() - 60_000);
    utimesSync(file, earlier, earlier);
  };
  writes(lines);
  const first = turns(file, IN_FOLDER);
  const d = await trackerDay(t, more === undefined ? first : (seen) => first.shift() ?? more(seen));
  assert.equal(await d.host.need('sheet-links'), 'ready');
  d.tracker('pipeline');
  await openFolder(d, folder);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Put my list into the pipeline.'), 'succeeded');
  assert.equal(d.told()['written'], 6, JSON.stringify(d.told()));
  assert.equal(await d.ask(thread, IN_FOLDER), 'succeeded');
  assert.match(d.told()['goes'] as string, /^Both ways\./);
  await until('the first look', () => d.rows('SELECT 1 FROM sheet_base').length === 6, SOON_MS);
  return { d, thread, folder, file, writes, read: () => readFileSync(file, 'utf8') };
}

/** The same with a sheet at Google that nobody else can open. */
export async function onlineBoth(t: TestContext) {
  const web = await startFixtureWeb(t);
  const world = sheetsWorld(web);
  const online = world.sheets.add({ id: 'orchard-pipeline', name: 'Orchard pipeline' });
  const rows = Array.from({ length: 6 }, (_, i) => [`Firm ${i + 1}`, `Person ${i + 1}`, 'lead', 'Call']);
  online.page('Firms', [['Company', 'Contact', 'Stage', 'Next step'], ...rows]);
  const d = await trackerDay(t, turns({ fileId: 'orchard-pipeline' }, ONLINE), {
    ...{ web, rules: mayConnect, asksEveryMs: 2_000 },
  });
  for (const part of ['connections', 'cloud-files', 'sheet-links'])
    assert.equal(await d.host.need(part), 'ready', part);
  d.tracker('pipeline');
  await connectSheets(d, world);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Put my orchard sheet into the pipeline.'), 'succeeded');
  assert.equal(d.told()['written'], 6, JSON.stringify(d.told()));
  assert.equal(await d.ask(thread, ONLINE), 'succeeded');
  await until('the first look', () => d.rows('SELECT 1 FROM sheet_base').length === 6, SOON_MS);
  return { d, thread, online, web };
}

/** How often a step brought a next step out of the sheet into this row since the list: with neither a device nor a run. */
export const stepsInto = (d: TrackerDay, firm: string): number =>
  d.rows(
    `SELECT 1 FROM record_history h JOIN records r ON r.id = h.record_id
     WHERE r.data ->> '$.firm' = ? AND h.rev > 1 AND h.device_id IS NULL AND h.run_id IS NULL
       AND json_type(h.after, '$.next_step') IS NOT NULL`,
    firm,
  ).length;
