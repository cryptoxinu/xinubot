import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls } from '../documents/support/talk.ts';
import { automationApp } from '../support/automation-app.ts';
import { ownerRoot } from '../support/folders.ts';
import { until } from '../support/model-lab.ts';
import { openFolder } from '../support/open-folder.ts';
import { gitIn } from '../support/real-git.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { beginNow } from '../support/triggers-now.ts';
import { type Row, trackerDay } from '../trackers/support/day.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const HEADER = 'Company,Contact,Stage,Next step';
const LINES = Array.from({ length: 40 }, (_, i) => `Firm ${i + 1},Person ${i + 1},lead,Call`);
const sheet = (changes: Record<number, string>): string =>
  [HEADER, ...LINES.map((line, i) => changes[i + 1] ?? line), ''].join('\n');
/** The system tells of a change at once, and nothing here takes the five minutes after which it is looked for anyway. */
const SOON_MS = 60_000;

/** The same daemon as a process, with a plain child in the place of the sandbox. */
const CHILD = join(import.meta.dirname, 'child.ts');
/** What there is of the automations of links. */
const MADE = "SELECT 1 FROM automations WHERE provenance = 'system'";

/** The daemon with a sheet of the owner that a tracker follows, once the first look is over. */
async function followed(t: TestContext) {
  const folder = join(ownerRoot(t), 'orchard');
  mkdirSync(folder);
  const file = join(folder, 'pipeline.csv');
  let written = Date.now() - 3_600_000;
  const writes = (text: string): void => {
    writeFileSync(file, text);
    // Each version is a minute younger than the one before, and none was written this moment.
    written += 60_000;
    utimesSync(file, new Date(written), new Date(written));
  };
  writes(sheet({}));
  const d = await trackerDay(t, [
    calls('tracker', { op: 'fill', collection: 'pipeline', source: file }),
    says('They are in.'),
    calls('tracker', { op: 'link', collection: 'pipeline', said: 'Keep it in step with the sheet.' }),
    says('It follows the sheet now.'),
  ]);
  assert.equal(await d.host.need('sheet-links'), 'ready');
  d.tracker('pipeline');
  await openFolder(d, folder);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Put my list into the pipeline.'), 'succeeded');
  assert.equal(d.told()['written'], 40, JSON.stringify(d.told()));
  assert.equal(await d.ask(thread, 'Keep it in step with the sheet.'), 'succeeded');
  assert.equal(d.told()['says'], 'Pipeline now follows pipeline.csv. The sheet wins.');
  d.script.check();
  const link = () => d.rows('SELECT state, why, next, seen FROM sheet_links')[0] ?? {};
  /** The version of the file that lies there now was looked at. */
  const seen = (): Promise<void> => {
    const { size } = statSync(file);
    return until('the look at the sheet', () => link()['seen'] === `${size}:${written}`, SOON_MS);
  };
  const rows = async (): Promise<Map<string, Row>> => {
    const all = new Map<string, Row>();
    for (const r of (await d.page('pipeline')).rows) all.set(r.data['firm'] as string, r);
    return all;
  };
  const app = automationApp(d.phone);
  const own = async () => (await app.all()).filter((a) => a.name.endsWith('follows its sheet'));
  await seen();
  return { d, app, own, folder, file, writes, seen, rows, link };
}

test('daemon.sheet_link: a list is filled, followed, stepped and taken back, and the model is asked for the words alone', async (t) => {
  const { d, file, writes, seen, rows, link } = await followed(t);
  const asked = d.script.seen.length;

  assert.equal((await rows()).size, 40);
  const before = statSync(file).mtimeMs;
  writes(
    sheet({
      3: 'Firm 3,Person 3,meeting,Call',
      7: 'Firm 7,Person 7,lead,Send the deck',
      // A new name is one line gone and one new.
      9: 'Firm Nine,Person 9,lead,Call',
    }),
  );
  assert.ok(statSync(file).mtimeMs > before);
  await seen();
  const stepped = await rows();
  assert.deepEqual(
    [stepped.get('Firm 3')?.data['stage'], stepped.get('Firm 7')?.data['next_step']],
    ['meeting', 'Send the deck'],
    d.lines.slice(-5).join(''),
  );
  assert.deepEqual([stepped.has('Firm 9'), stepped.has('Firm Nine'), stepped.size], [false, true, 40]);
  // Nothing was replaced that somebody had changed, so nothing is said.
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE json_extract(body, '$.code') = 'sheet_step'"), []);

  const third = stepped.get('Firm 3') ?? assert.fail();
  const { revisions } = (await d.phone.call('GET', `/records/${third.id}/history`)) as unknown as {
    revisions: { by: string; together?: number; evidence: { says: string }[] }[];
  };
  assert.deepEqual([revisions[0]?.by, revisions[0]?.together], ['Your sheet', 4]);
  assert.match(revisions[0]?.evidence[0]?.says ?? '', /row 4$/);
  const undone = await d.phone.change('POST', `/records/${third.id}/undo`, { rev: third.rev, all: true });
  assert.deepEqual(undone, { id: third.id, rev: third.rev + 1, change: 'changed' } satisfies JsonObject);
  const back = await rows();
  assert.deepEqual(
    [back.get('Firm 3')?.data['stage'], back.get('Firm 7')?.data['next_step'], back.has('Firm 9'), back.size],
    ['lead', 'Call', true, 40],
  );
  // Saved once more as it was, it is the same version.
  writes(readFileSync(file, 'utf8'));
  await seen();
  assert.deepEqual(await rows(), back, 'the same file is not taken again');
  assert.equal(d.script.seen.length, asked, 'no request for any of it');
  assert.doesNotMatch(
    d.lines.join(''),
    /Firm 3|Send the deck|pipeline\.csv/,
    'the log holds no value and no name',
  );

  // The real program goes on from what this one knew.
  const child = await d.asProcess();
  assert.deepEqual(await rows(), back);
  child.child.kill('SIGTERM');
  assert.equal((await child.ended).code, 0);
  const { state, why, next } = link();
  assert.deepEqual({ state, why, next }, { state: 'held', why: 'undone', next: 'step' });
});

test('daemon.sheet_starts: the owner sees what follows the sheet, stops it there, and goes on with one tap', async (t) => {
  const { d, app, own, folder, file, writes, seen, rows, link } = await followed(t);
  const [shown, ...others] = await own();
  assert.ok(shown);
  assert.deepEqual(
    [shown.name, shown.when, shown.enabled, others],
    ['Pipeline follows its sheet', 'when pipeline.csv changes', true, []],
  );
  assert.equal(d.rows("SELECT 1 FROM proposals WHERE kind = 'automation'").length, 0, 'nobody was asked');
  assert.equal(d.rows("SELECT 1 FROM runs WHERE source = 'automation'").length, 0, 'no run of a model');
  const { slug, bot } = shown;
  const inHome = (): string => gitIn(join(d.root, 'home'), 'cat-file', '--batch-all-objects', '--batch');
  const isPrivate = (when: string): void => {
    const all = inHome();
    for (const word of [folder, 'orchard', 'pipeline.csv'])
      assert.ok(!all.includes(word), `${word} stands in home/ or its history ${when}`);
  };
  isPrivate('while it follows');

  const stands = () =>
    d.rows(
      "SELECT id, body FROM cards WHERE state = 'open' AND json_extract(body, '$.code') = 'sheet_stands'",
    );
  const stops: (() => unknown)[] = [
    () => app.state(slug, 'pause'),
    // As a restore leaves it.
    () => d.store.tx((tx) => d.host.port('holds').add(tx, { bot, slug }, 'restore')),
    () => app.state(slug, 'disable'),
  ];
  for (const [i, stop] of stops.entries()) {
    await stop();
    await until('the card', () => stands().length === 1);
    assert.match(String(stands()[0]?.['body']), /Pipeline does not follow pipeline\.csv for now\. /);
    const before = link()['seen'];
    writes(sheet({ 3: `Firm 3,Person 3,lead,Call ${i}` }));
    assert.equal(link()['seen'], before);
    await d.taps(String(stands()[0]?.['id']), 'go_on');
    await seen();
    assert.equal((await rows()).get('Firm 3')?.data['next_step'], `Call ${i}`, 'what came meanwhile is in');
    assert.equal(stands().length, 0);
    assert.deepEqual(
      (await own()).map((a) => [a.enabled, a.holds]),
      [[true, []]],
    );
  }
  assert.equal(
    d.rows("SELECT 1 FROM cards WHERE json_extract(body, '$.code') LIKE 'automation_%'").length,
    0,
    'one card says it, and not two',
  );

  await app.state(slug, 'pause');
  await until('the card', () => stands().length === 1);
  await d.taps(String(stands()[0]?.['id']), 'unfollow');
  assert.deepEqual([link()['state'], await own(), stands().length], ['known', [], 0]);
  assert.equal((await rows()).size, 40, 'the rows stay');

  // Followed once more, and then deleted for good.
  d.store.tx((tx) => {
    const by = d.phone.id;
    d.host.port('sheetLinks').follow(tx, { space: 'personal', collection: 'pipeline', by });
  });
  await seen();
  const purger = d.host.port('purger');
  const all = await purger.gather(['col:personal/pipeline']);
  d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  await until('the end of its automation', () => d.rows(MADE).length === 0);
  assert.deepEqual([d.rows('SELECT 1 FROM sheet_links'), await own()], [[], []]);
  isPrivate('after the purge');
  assert.ok(statSync(file).size > 0, 'the file of the owner is theirs');
});

test('daemon.sheet_starts_killed: a link of an older build gets its automation at the next start, once, whatever the moment', async (t) => {
  const { d, own, writes, rows, link } = await followed(t);
  const [{ slug } = assert.fail()] = await own();
  // As an older build has left it: the link is there, and nothing beside it.
  d.store.tx((tx) => {
    tx.prepare("UPDATE sheet_links SET state = 'known'").run([]);
    d.host.port('ownJobs').end(tx, slug);
  });
  await until('it is gone', () => d.rows(MADE).length === 0);
  d.store.tx((tx) => tx.prepare("UPDATE sheet_links SET state = 'on'").run([]));
  writes(sheet({ 3: 'Firm 3,Person 3,meeting,Call' }));
  d.phone.drop();
  const first = await d.asProcess({ XINU_FAULT: 'amid_watch_move:1' }, CHILD);
  await beginNow(d.phone);
  assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
  assert.equal(d.rows(MADE).length, 1);

  const second = await d.asProcess({}, CHILD);
  const ends = async (): Promise<void> => {
    second.child.kill('SIGTERM');
    assert.equal((await second.ended).code, 0);
  };
  await beginNow(d.phone);
  const end = performance.now() + SOON_MS;
  while ((await rows()).get('Firm 3')?.data['stage'] !== 'meeting') {
    if (performance.now() > end) {
      const lines = second.lines().filter((line) => !line.includes('"gateway.request"'));
      // Nobody else can read the database while a daemon is at work.
      await ends();
      const [due, watched] = [d.rows('SELECT * FROM occurrences'), d.rows('SELECT * FROM watches')];
      assert.fail(JSON.stringify({ due, watched, link: link(), lines: lines.slice(-40) }));
    }
    await d.phone.sync();
  }
  assert.equal((await own()).length, 1);
  await ends();
  assert.equal(d.rows(MADE).length, 1);
  assert.deepEqual(
    d.rows("SELECT automation FROM watches WHERE source = 'registered:sheet'").map((w) => w['automation']),
    [slug],
  );
  assert.equal(d.rows("SELECT 1 FROM proposals WHERE kind = 'automation'").length, 0);
  assert.equal(d.rows(`${MADE} AND json_extract(authority, '$.by') = 'free'`).length, 1);
});
