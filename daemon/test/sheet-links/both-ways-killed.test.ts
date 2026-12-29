import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { sameInternet } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { beginNow } from '../support/triggers-now.ts';
import type { TrackerDay } from '../trackers/support/day.ts';
import { CHILD, LATE_MS, edits, inFolder, onlineBoth, sheet, state, stepsInto, valueOf } from './both-day.ts';

/** What the owner writes in each of the lives: the first value of all once more, as soon as another one is in the sheet. */
const NEXT = ['Second', 'Third', 'Fourth', 'Call', 'Fifth', 'Call', 'Sixth'];

/**
 * One life of the daemon after the other, each of which ends at another point of the way into the sheet. In each the owner
 * changes the same value again, before any step has seen what the last one has left.
 */
async function lives(
  d: TrackerDay,
  points: readonly string[],
  o: { main: string; env?: NodeJS.ProcessEnv; ended?: () => void },
): Promise<void> {
  assert.ok(points.length <= NEXT.length);
  const late: string[] = [];
  for (const [i, point] of points.entries()) {
    d.phone.drop();
    const life = await d.asProcess({ ...o.env, XINU_FAULT: `${point}:1` }, o.main);
    // The part that writes begins later than the one that keeps the rows, so this is there before the last life is made up for.
    const isIn = await edits(d, 'Firm 3', { next_step: NEXT[i] ?? '' }).then(
      () => true,
      () => false,
    );
    if (!isIn) late.push(point);
    await beginNow(d.phone);
    let end: Awaited<typeof life.ended> | null = null;
    void life.ended.then((e) => {
      end = e;
    });
    await until(`the end at ${point}`, () => end !== null, LATE_MS).catch(async (e: unknown) => {
      life.child.kill('SIGKILL');
      await life.ended;
      assert.fail(`${String(e)} ${state(d)}\n${life.lines().slice(-20).join('\n')}`);
    });
    assert.deepEqual(end, { code: null, signal: 'SIGKILL' }, point);
    o.ended?.();
  }
  assert.ok(late.length <= 1, `in most lives the owner was first: ${late.join()}`);
}

test('daemon.both_ways_killed_edits: killed at each point on the way into a file, the last word of the owner is in both', async (t) => {
  const { d, read } = await inFolder(t);
  await lives(d, ['sheet_noted', 'doc_after_row', 'doc_written', 'doc_before_end', 'sheet_written'], {
    main: CHILD,
  });
  d.phone.drop();
  const last = await d.asProcess({}, CHILD);
  await beginNow(d.phone);
  await edits(d, 'Firm 3', { next_step: 'The last word' });
  const third = 'Firm 3,"Person, 3",lead,The last word,  x3 ';
  await until('the last word', () => read() === sheet({ 3: third }), LATE_MS);
  // A step over that version has been there before this one goes in.
  await edits(d, 'Firm 4', { next_step: 'Write' });
  const both = sheet({ 3: third, 4: 'Firm 4,"Person, 4",lead,Write,  x4 ' });
  await until('the other cell', () => read() === both, LATE_MS);
  assert.equal(await valueOf(d, 'Firm 3', 'next_step'), 'The last word');
  last.child.kill('SIGTERM');
  assert.equal((await last.ended).code, 0);
  assert.deepEqual([d.notices('sheet_step'), stepsInto(d, 'Firm 3')], [[], 0], state(d));
});

test('daemon.both_ways_killed_online: the same at a service', async (t) => {
  const { d, online, web } = await onlineBoth(t);
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder);
  const env = sameInternet(web, folder);
  const main = join(import.meta.dirname, 'child-online.ts');
  let [known, at] = [0, Date.now()];
  /** The service tells that the sheet is another one after each edit that it has taken. */
  const changed = (): void => {
    if (online.batches.length === known) return;
    known = online.batches.length;
    online.file.changed = new Date((at += 60_000)).toISOString();
  };
  const POINTS = [
    ...['sheet_noted', 'online_after_row', 'online_sent', 'online_taken'],
    ...['online_before_end', 'online_ended', 'sheet_written'],
  ];
  await lives(d, POINTS, { main, env, ended: changed });
  d.phone.drop();
  const last = await d.asProcess(env, main);
  await beginNow(d.phone);
  await edits(d, 'Firm 3', { next_step: 'The last word' });
  const is = (ref: string, value: string): Promise<void> =>
    until(`${ref} is ${value}`, () => (changed(), online.at(ref) === value), LATE_MS).catch(
      async (e: unknown) => {
        last.child.kill('SIGKILL');
        await last.ended;
        assert.fail(`${String(e)} ${state(d)}\n${last.lines().slice(-20).join('\n')}`);
      },
    );
  await is('D4', 'The last word');
  changed();
  await edits(d, 'Firm 4', { next_step: 'Write' });
  await is('D5', 'Write');
  assert.equal(online.at('D4'), 'The last word');
  assert.equal(await valueOf(d, 'Firm 3', 'next_step'), 'The last word');
  last.child.kill('SIGTERM');
  assert.equal((await last.ended).code, 0);
  assert.deepEqual([d.notices('sheet_step'), stepsInto(d, 'Firm 3')], [[], 0], state(d));
});
