import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls } from '../documents/support/talk.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { LATE_MS, edits, inFolder, says, sheet, state } from './both-day.ts';

const [ON_FILE, ON_ROW] = ['Look at what is new in the list.', 'Look at what is new in the pipeline.'];

test('daemon.sheet_loop: what an automation writes goes from its tracker into the file, and never starts what led to it', async (t) => {
  let ideas = 0;
  /** Each time that one of them is started it has another idea, each for a row of its own. */
  const more = (seen: Seen): Turn => {
    const n = [ON_FILE, ON_ROW].findIndex((x) => textOf(seen).includes(x));
    if (n < 0 || seen.blocks.at(-1)?.type === 'tool_result') return says('Done.');
    const firm = n === 0 ? 2 : 4;
    return calls('tracker', {
      ...{ op: 'upsert', collection: 'pipeline', key: { firm: `Firm ${firm}`, contact: `Person, ${firm}` } },
      values: { next_step: `Idea ${++ideas}` },
    });
  };
  const { d, file, read } = await inFolder(t, {
    lines: sheet({ 2: 'Firm 2,"Person, 2",lead,,  x2 ', 4: 'Firm 4,"Person, 4",lead,,  x4 ' }),
    more,
  });
  for (const part of ['scheduler', 'triggers']) assert.equal(await d.host.need(part), 'ready', part);
  const [link] = d.rows('SELECT folder_id, rel_path FROM sheet_links');
  const path = { folderId: String(link?.['folder_id']), relPath: String(link?.['rel_path']) };
  const app = automationApp(d.phone);
  const when = { op: 'updated' as const, field: 'next_step' };
  const [money, tools] = [{ perRunMicro: 50_000, perDayMicro: 5_000_000 }, ['tracker']];
  await app.on(
    automation({
      ...{ slug: 'on-file', name: 'On the file', prompt: ON_FILE, budget: money, tools },
      trigger: { kind: 'file', path },
    }),
  );
  await app.on(
    automation({
      ...{ slug: 'on-row', name: 'On the row', prompt: ON_ROW, budget: money, tools },
      trigger: { kind: 'tracker', space: 'personal', collection: 'pipeline', when },
    }),
  );
  /** How often it has worked. One that makes no card has nothing to tell, whatever it wrote. */
  const worked = (slug: string): number =>
    d.rows(
      "SELECT 1 FROM occurrences WHERE automation = ? AND run_id IS NOT NULL AND state IN ('done', 'nothing_to_do')",
      slug,
    ).length;
  /** How often it was not started, as it had led to that itself. */
  const kept = (slug: string): number =>
    d.rows("SELECT 1 FROM occurrences WHERE automation = ? AND reason = 'chain'", slug).length;
  /** Both watches have seen all that there is, and nothing of it is still open. */
  const isQuiet = (): boolean => {
    const states = new Map(
      d
        .rows("SELECT automation, state FROM watches WHERE automation IN ('on-file', 'on-row')")
        .map((w) => [w['automation'] as string, JSON.parse(w['state'] as string) as JsonObject]),
    );
    const [newest] = d.rows("SELECT max(seq) AS seq FROM events WHERE type = 'record.changed'");
    const seen = states.get('on-file') as { seen?: string; entries?: Record<string, string> } | undefined;
    const isSeen =
      seen?.seen === undefined &&
      Object.values(seen?.entries ?? {}).some((mark) => mark.startsWith(`${statSync(file).size}:`));
    const open = d.rows("SELECT 1 FROM occurrences WHERE state IN ('due', 'running')").length;
    return isSeen && Number(states.get('on-row')?.['seq']) >= Number(newest?.['seq']) && open === 0;
  };
  const fails = (e: unknown): never => {
    const all = d.rows('SELECT automation, state, reason, trigger_key FROM occurrences');
    const seen = d.rows('SELECT automation, state, failures FROM watches');
    return assert.fail(`${String(e)} ${read()} ${JSON.stringify({ all, seen })} ${state(d)}`);
  };
  const ends = async (n: { file: number; row: number }): Promise<void> => {
    const isBoth = (): boolean => worked('on-file') >= n.file && worked('on-row') >= n.row;
    await until('both have worked', isBoth, LATE_MS).catch(fails);
    await until('nothing more comes of it', isQuiet, LATE_MS).catch(fails);
  };

  const isWatched = (): boolean =>
    d.rows("SELECT 1 FROM watches WHERE automation = 'on-file' AND state ->> '$.entries' IS NOT NULL")
      .length === 1;
  await until('the file is watched', isWatched, LATE_MS).catch(fails);
  // Begun by hand, with nothing before it: its row starts the other one, and its value goes into the file that it watches.
  await app.run('on-file');
  const theirs = 'Firm 2,"Person, 2",lead,Idea 1,  x2 ';
  await until('the cell', () => read().includes(theirs), LATE_MS).catch(fails);
  await until('the file is seen', () => kept('on-file') + worked('on-file') >= 2, LATE_MS).catch(fails);
  await ends({ file: 1, row: 1 });
  assert.deepEqual([worked('on-file'), worked('on-row')], [1, 1], 'it ends after the first round');
  assert.deepEqual([kept('on-file'), kept('on-row')], [1, 1], 'neither starts itself');

  // The hand of the owner starts both again, the one by the row and the other by the file.
  await edits(d, 'Firm 5', { next_step: 'By hand' });
  await until('the other cell', () => read().includes('Firm 5,"Person, 5",lead,By hand,'), LATE_MS).catch(
    fails,
  );
  await ends({ file: 2, row: 2 });
  assert.equal(worked('on-file'), 2);
  assert.ok(worked('on-row') <= 3, 'once for the owner, and once for what the other one wrote');
});
