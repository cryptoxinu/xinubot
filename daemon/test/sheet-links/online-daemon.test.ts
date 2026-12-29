import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calls } from '../documents/support/talk.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { Typed } from '../support/fake-sheets.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { connectPart, mayConnect } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { sheetsWorld } from '../support/sheets-daemon.ts';
import { trackerDay } from '../trackers/support/day.ts';
import { questionOf } from './online-lab.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** An account takes sixty requests in a minute, so it is not asked more often than this. */
const EVERY_MS = 2_000;
const SOON_MS = 60_000;
const FILE = 'orchard-pipeline';
const ROWS: Typed[][] = [
  ['Company', 'Contact', 'Stage', 'Next step'],
  ...Array.from({ length: 12 }, (_, i) => [`Firm ${i + 1}`, `Person ${i + 1}`, 'lead', 'Call']),
];

test('daemon.sheet_online: an account that only reads is enough, and what others may have written waits for a tap', async (t) => {
  const web = await startFixtureWeb(t);
  const world = sheetsWorld(web);
  const sheet = world.sheets.add({ id: FILE, name: 'Orchard pipeline' });
  sheet.page('Firms', ROWS);
  let written = Date.now() - 3_600_000;
  const types = (ref: string, value: string): void => {
    sheet.type(ref, value);
    sheet.file.changed = new Date((written += 60_000)).toISOString();
  };
  const d = await trackerDay(
    t,
    [
      calls('tracker', { op: 'fill', collection: 'pipeline', source: { fileId: FILE } }),
      says('They are in.'),
      calls('tracker', { op: 'link', collection: 'pipeline', said: 'Keep it in step with the sheet.' }),
      says('It follows the sheet now.'),
    ],
    { web, rules: mayConnect, asksEveryMs: EVERY_MS },
  );
  for (const part of ['connections', 'cloud-files', 'sheet-links'])
    assert.equal(await d.host.need(part), 'ready', part);
  d.tracker('pipeline');
  await connectPart(d, world.auth, 'google_files', sam, 'personal');
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Put my orchard sheet into the pipeline.'), 'succeeded');
  assert.equal(d.told()['written'], 12, JSON.stringify(d.told()));
  assert.equal(await d.ask(thread, 'Keep it in step with the sheet.'), 'succeeded');
  assert.equal(d.told()['says'], 'Pipeline now follows Orchard pipeline. The sheet wins.');
  const asked = d.script.seen.length;

  const link = () => ({ ...d.rows('SELECT state, why FROM sheet_links')[0] });
  const stages = async (): Promise<Map<unknown, unknown>> =>
    new Map((await d.page('pipeline')).rows.map((r) => [r.data['firm'], r.data['stage']]));
  const lines = (): number => d.rows('SELECT 1 FROM sheet_base').length;
  await until('the first look at the sheet', () => lines() === 12, SOON_MS);
  const isIn = (stage: string): Promise<void> =>
    until(
      `the step to ${stage}`,
      () => d.rows("SELECT 1 FROM records WHERE data ->> '$.stage' = ?", stage).length > 0,
      SOON_MS,
    );
  types('C4', 'meeting');
  await isIn('meeting');
  assert.equal((await stages()).get('Firm 3'), 'meeting');

  // Somebody else is let in, and writes.
  sheet.file.others = [{ role: 'writer', kind: 'user', email: 'dana@example.com' }];
  types('C5', 'passed');
  await until('the end of the following', () => link()['state'] === 'held', SOON_MS);
  assert.match(d.notice('sheet_held').text, /Somebody else can open the sheet/);
  assert.equal((await stages()).get('Firm 4'), 'lead');
  sheet.file.others = [];
  await d.taps(d.notice('sheet_held').id, 'go_on');
  await until('the card', () => d.notices('sheet_review').length > 0, SOON_MS);
  assert.match(d.notice('sheet_review').text, /^• Firm 4, Person 4: stage from “lead” to “passed”$/m);
  assert.equal((await stages()).get('Firm 4'), 'lead');
  await d.taps(d.notice('sheet_review').id, 'use_now');
  await isIn('passed');
  assert.deepEqual([(await stages()).get('Firm 4'), link()], ['passed', { state: 'on', why: null }]);

  // It has asked the owner for reading and for nothing else, and has written nothing.
  const scopes = world.auth.grants.flatMap((g) => g.scopes).filter((s) => /drive|spreadsheets/.test(s));
  assert.ok(scopes.length > 0 && scopes.every((s) => s.endsWith('.readonly')), scopes.join(' '));
  const questions = web.asked
    .filter((a) => ['www.googleapis.com', 'sheets.googleapis.com'].includes(a.host) && a.path.includes(FILE))
    .map(questionOf);
  assert.ok(questions.includes('cells'));
  assert.deepEqual(sheet.batches, []);
  assert.equal(d.script.seen.length, asked, 'no request to a model for any of it');
  assert.doesNotMatch(
    d.lines.join(''),
    /Orchard|Firm 4|orchard-pipeline/,
    'the log holds no value and no name',
  );
});
