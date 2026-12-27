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

test('daemon.sheet_loop: what an automation writes in a tracker goes into its file, and starts no automation that led to it', async (t) => {
  let ideas = 0;
  /** Each time it is started it has another idea for the same row. */
  const more = (seen: Seen): Turn => {
    const isOurs = [ON_FILE, ON_ROW].some((x) => textOf(seen).includes(x));
    if (!isOurs || seen.blocks.at(-1)?.type === 'tool_result') return says('Done.');
    return calls('tracker', {
      ...{ op: 'upsert', collection: 'pipeline', key: { firm: 'Firm 2', contact: 'Person, 2' } },
      values: { next_step: `Idea ${++ideas}` },
    });
  };
  const { d, file, read } = await inFolder(t, {
    lines: sheet({ 2: 'Firm 2,"Person, 2",lead,,  x2 ' }),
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
  const fired = (slug: string): number =>
    d.rows(
      "SELECT 1 FROM occurrences WHERE automation = ? AND run_id IS NOT NULL AND state IN ('done', 'nothing_to_do')",
      slug,
    ).length;
  const runs = (): number => fired('on-file') + fired('on-row');
  /** Both watches have seen all that there is, nothing of it has started anything that is still open, and both sides agree. */
  const isQuiet = (): boolean => {
    const states = new Map(
      d
        .rows("SELECT automation, state FROM watches WHERE automation IN ('on-file', 'on-row')")
        .map((w) => [String(w['automation']), JSON.parse(String(w['state'])) as JsonObject]),
    );
    const [newest] = d.rows("SELECT max(seq) AS seq FROM events WHERE type = 'record.changed'");
    const seen = states.get('on-file') as { seen?: string; entries?: Record<string, string> } | undefined;
    const isSeen =
      seen?.seen === undefined &&
      Object.values(seen?.entries ?? {}).some((mark) => mark.startsWith(`${statSync(file).size}:`));
    const open = d.rows("SELECT 1 FROM occurrences WHERE state IN ('due', 'running')").length;
    const [row] = d.rows(
      `SELECT r.data ->> '$.next_step' AS here, b.data ->> '$.next_step' AS there FROM records r
         JOIN sheet_base b ON b.record_id = r.id WHERE r.data ->> '$.firm' = 'Firm 2'`,
    );
    const isEven =
      row?.['here'] === row?.['there'] && read().includes(`lead,${String(row?.['here'] ?? '')},`);
    return isSeen && Number(states.get('on-row')?.['seq']) >= Number(newest?.['seq']) && open === 0 && isEven;
  };
  const ends = async (n: { file: number; row: number }): Promise<void> => {
    const fails = (e: unknown): never => {
      const all = d.rows('SELECT automation, state, reason, trigger_key FROM occurrences');
      const seen = d.rows('SELECT automation, state, failures FROM watches');
      return assert.fail(`${String(e)} after ${runs()} runs, ${JSON.stringify({ all, seen })} ${state(d)}`);
    };
    const isBoth = (): boolean => fired('on-file') >= n.file && fired('on-row') >= n.row;
    await until('both have worked', isBoth, LATE_MS).catch(fails);
    await until('nothing more comes of it', isQuiet, LATE_MS).catch(fails);
  };

  // By the hand of the owner: the row starts the one, and the file, into which that goes, the other.
  await edits(d, 'Firm 5', { next_step: 'Mine' });
  await ends({ file: 1, row: 1 });
  const first = runs();
  assert.ok(ideas >= 2, 'each of them has written');
  assert.ok(first <= 4, `each may answer the other once: ${first}`);

  // The next word of the owner starts both again, so neither had stopped.
  const [file1, row1] = [fired('on-file'), fired('on-row')];
  await edits(d, 'Firm 6', { next_step: 'Mine, too' });
  await ends({ file: file1 + 1, row: row1 + 1 });
  assert.ok(runs() - first <= 4, `${runs() - first} more`);
});
