import assert from 'node:assert/strict';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { until } from '../support/model-lab.ts';
import { beginNow } from '../support/triggers-now.ts';
import {
  CHILD,
  LATE_MS,
  SOON_MS,
  edits,
  holds,
  inFolder,
  isEven,
  onlineBoth,
  sheet,
  state,
  valueOf,
} from './both-day.ts';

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
  const { d, online } = await onlineBoth(t);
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
