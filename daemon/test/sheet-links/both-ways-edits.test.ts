import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import type { TrackerDay } from '../trackers/support/day.ts';
import {
  LATE_MS,
  SOON_MS,
  edits,
  holds,
  inFolder,
  isEven,
  onlineBoth,
  sheet,
  state,
  stepsInto,
  valueOf,
} from './both-day.ts';

const third = (next: string): string => sheet({ 3: `Firm 3,"Person, 3",lead,${next},  x3 ` });

test('daemon.both_ways_again: an edit made before the next look follows the last one, and nothing old comes back', async (t) => {
  const { d, read } = await inFolder(t);
  // Each comes the moment that the one before stands in the file, which no step has looked at since.
  for (const next of ['Second', 'Third', 'Call', 'Fourth', 'Call']) {
    await edits(d, 'Firm 3', { next_step: next });
    await until(`the cell holds ${next}`, () => read() === third(next), SOON_MS).catch((e: unknown) =>
      assert.fail(`${String(e)} ${read()} ${state(d)}`),
    );
    await holds(d, 'Firm 3', 'next_step', next);
  }
  // The step over the last version has been there once this one is in.
  await edits(d, 'Firm 1', { next_step: 'Wait' });
  await isEven(d, 'Firm 1', 'next_step', 'Wait');
  await until('a step after it', () => d.rows('SELECT 1 FROM doc_edits').length === 6, SOON_MS);
  assert.equal(await valueOf(d, 'Firm 3', 'next_step'), 'Call');
  assert.deepEqual([d.notices('sheet_step'), stepsInto(d, 'Firm 3')], [[], 0]);
});

test('daemon.both_ways_again_online: the same at a service', async (t) => {
  const { d, online } = await onlineBoth(t);
  const isWritten = (): void => {
    online.file.changed = new Date(Date.now() + online.batches.length * 60_000).toISOString();
  };
  for (const next of ['Second', 'Third', 'Call', 'Fourth', 'Call']) {
    const before = online.batches.length;
    await edits(d, 'Firm 3', { next_step: next });
    await until(
      `the cell holds ${next}`,
      () => online.batches.length > before && online.at('D4') === next,
      // So many requests of one account in a minute have to wait for their turn.
      LATE_MS,
    ).catch((e: unknown) => assert.fail(`${String(e)} ${String(online.at('D4'))} ${state(d)}`));
    isWritten();
    await holds(d, 'Firm 3', 'next_step', next);
  }
  await edits(d, 'Firm 1', { next_step: 'Wait' });
  await until('the other cell', () => online.at('D2') === 'Wait', LATE_MS);
  isWritten();
  await isEven(d, 'Firm 1', 'next_step', 'Wait');
  assert.equal(await valueOf(d, 'Firm 3', 'next_step'), 'Call');
  assert.equal(online.at('D4'), 'Call');
  assert.deepEqual([d.notices('sheet_step'), stepsInto(d, 'Firm 3')], [[], 0]);
});

test('daemon.both_ways_undone: what was taken back in the sheet can be written once more', async (t) => {
  const { d, read } = await inFolder(t);
  const is = (text: string): Promise<void> =>
    until('the file', () => read() === text, SOON_MS).catch((e: unknown) =>
      assert.fail(`${String(e)} ${read()} ${state(d)}`),
    );
  await edits(d, 'Firm 3', { next_step: 'Visit' });
  await is(third('Visit'));
  await until('its notice', () => d.notices('files_changed').length === 1, SOON_MS);
  await d.taps(d.notice('files_changed').id, 'undo');
  await is(sheet());
  await holds(d, 'Firm 3', 'next_step', 'Call');
  await edits(d, 'Firm 3', { next_step: 'Visit' });
  await is(third('Visit'));
  await isEven(d, 'Firm 3', 'next_step', 'Visit');
});

test('daemon.both_ways_words: words that are no day stay until the owner says so, and one refused value holds up no other', async (t) => {
  const WORDS = 'after Easter, once Dana is back';
  // The cell had quotes, and it keeps them.
  const DAY = '"2027-04-12"';
  const lines = (o: { due?: string; next?: Record<number, string> } = {}): string =>
    [
      'Company,Contact,Stage,Next step,Next step due',
      ...Array.from({ length: 6 }, (_, i) =>
        [`Firm ${i + 1}`, `Person ${i + 1}`, 'lead', o.next?.[i + 1] ?? 'Call']
          .join()
          .concat(i === 0 ? `,${o.due ?? `"${WORDS}"`}` : ','),
      ),
      '',
    ].join('\n');
  const { d, read } = await inFolder(t, { lines: lines() });
  const is = (text: string): Promise<void> =>
    until('the file', () => read() === text, SOON_MS).catch((e: unknown) =>
      assert.fail(`${String(e)} ${read()} ${state(d)}`),
    );
  await edits(d, 'Firm 1', { next_step_due: '2027-04-12' });
  await edits(d, 'Firm 2', { next_step: 'Write' });
  await is(lines({ next: { 2: 'Write' } }));
  await until('the card', () => d.notices('sheet_stays').length === 1, SOON_MS);
  const card = d.notice('sheet_stays');
  assert.match(
    card.text,
    new RegExp(`E2 holds “${WORDS}”, so the next step due of Firm 1.*stays in the tracker`),
  );
  await d.taps(card.id, 'other');
  await is(lines({ next: { 2: 'Write' }, due: DAY }));

  // A program that opens such a file would take this for a formula, so the file does not take it.
  const PHONE = '+1 202-555-0142 call';
  await edits(d, 'Firm 3', { next_step: PHONE });
  await edits(d, 'Firm 4', { next_step: 'Ask' });
  await is(lines({ next: { 2: 'Write', 4: 'Ask' }, due: DAY }));
  await until('its card', () => d.notices('sheet_stays').length === 1, SOON_MS);
  const refused = d.notice('sheet_stays');
  assert.match(refused.text, /D4 cannot hold it, so the next step of Firm 3.*\+1 202-555-0142 call/);
  await edits(d, 'Firm 5', { next_step: 'Visit' });
  const last = lines({ next: { 2: 'Write', 4: 'Ask', 5: 'Visit' }, due: DAY });
  await is(last);
  await isEven(d, 'Firm 5', 'next_step', 'Visit');
  assert.deepEqual(
    d.notices('sheet_stays').map((n) => n.id),
    [refused.id],
    'the same value is told once',
  );
  await edits(d, 'Firm 3', { next_step: 'Call them' });
  await is(last.replace('Firm 3,Person 3,lead,Call', 'Firm 3,Person 3,lead,Call them'));
  await until('the card is settled', () => d.notices('sheet_stays').length === 0, SOON_MS);
});

/** The owner deletes this row for good, as they do it on the phone. */
async function purges(d: TrackerDay, firm: string): Promise<{ kinds: string[] }> {
  const id = (await d.page('pipeline')).rows.find((r) => r.data['firm'] === firm)?.id ?? assert.fail(firm);
  const refs = [id];
  const card = await d.host.port('purger').card(refs, d.phone.id);
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await d.host.port('purger').idle();
  return { kinds: card.items.map((i) => i.kind) };
}
/** Every table and every kept version in which these words still stand. */
const placesOf = (d: TrackerDay, words: string): string[] => {
  // One table is the store's own, and nobody else may read it.
  const tables = d.rows(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name <> 'owner_state' AND sql NOT LIKE '%VIRTUAL%'",
  );
  const blobs = join(d.root, 'blobs');
  return [
    ...tables.flatMap(({ name }) =>
      JSON.stringify(d.rows(`SELECT * FROM "${String(name)}"`)).includes(words) ? [String(name)] : [],
    ),
    ...readdirSync(blobs, { recursive: true, withFileTypes: true }).flatMap((f) =>
      f.isFile() && readFileSync(join(f.parentPath, f.name), 'latin1').includes(words) ? ['a kept file'] : [],
    ),
  ];
};

test('daemon.both_ways_purged: with a row go the edits that brought its words into the sheet, and what they replaced', async (t) => {
  const { d, read } = await inFolder(t);
  await edits(d, 'Firm 3', { next_step: 'See the quokkas' });
  await until('the first', () => read() === third('See the quokkas'), SOON_MS);
  await edits(d, 'Firm 3', { next_step: 'Nothing planned' });
  await until('the second', () => read() === third('Nothing planned'), SOON_MS);
  await isEven(d, 'Firm 3', 'next_step', 'Nothing planned');
  await edits(d, 'Firm 5', { next_step: 'Stay' });
  await isEven(d, 'Firm 5', 'next_step', 'Stay');
  const before = placesOf(d, 'quokkas');
  for (const place of ['doc_edits', 'a kept file']) assert.ok(before.includes(place), before.join());

  const { kinds } = await purges(d, 'Firm 3');
  assert.ok(kinds.filter((k) => k === 'document').length >= 2, `the card names the edits: ${kinds.join()}`);
  assert.deepEqual(placesOf(d, 'quokkas'), []);
  assert.equal(d.rows('SELECT 1 FROM doc_edits').length, 1, 'the edit of another row stays');
});

test('daemon.both_ways_purged_online: the same for a sheet at a service', async (t) => {
  const { d, online } = await onlineBoth(t);
  await edits(d, 'Firm 3', { next_step: 'See the quokkas' });
  await until('the first', () => online.at('D4') === 'See the quokkas', SOON_MS);
  online.file.changed = new Date(Date.now() + 60_000).toISOString();
  await isEven(d, 'Firm 3', 'next_step', 'See the quokkas');
  await edits(d, 'Firm 5', { next_step: 'Stay' });
  await until('the other', () => online.at('D6') === 'Stay', SOON_MS);
  online.file.changed = new Date(Date.now() + 120_000).toISOString();
  await isEven(d, 'Firm 5', 'next_step', 'Stay');
  assert.ok(placesOf(d, 'quokkas').includes('doc_edits'));

  const { kinds } = await purges(d, 'Firm 3');
  assert.ok(kinds.includes('document'), `the card names the edit: ${kinds.join()}`);
  assert.deepEqual(placesOf(d, 'quokkas'), []);
  assert.equal(d.rows('SELECT 1 FROM doc_edits').length, 1, 'the edit of another row stays');
});
