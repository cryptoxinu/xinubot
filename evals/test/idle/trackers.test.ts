import assert from 'node:assert/strict';
import { test } from 'node:test';
import { edits, inFolder, says } from '../../../daemon/test/sheet-links/both-day.ts';
import { automationApp } from '../../../daemon/test/support/automation-app.ts';
import { automation } from '../../../daemon/test/support/automations.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import { sayMetric } from '../../src/say.ts';

const MINUTE_MS = 60_000;
const AUTOMATIONS = 20;

test('idle.trackers: twenty automations on a tracker and a sheet in step with it ask no model while nothing changes', async (t) => {
  const { d } = await inFolder(t, { more: () => says('Done.') });
  for (const part of ['scheduler', 'triggers'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const app = automationApp(d.phone);
  for (let i = 0; i < AUTOMATIONS; i++)
    await app.on(
      automation({
        ...{ name: `Watch ${i}`, slug: `watch-${i}`, prompt: 'Say what to bring to these firms.' },
        trigger: {
          ...{ kind: 'tracker' as const, space: 'personal', collection: 'pipeline' },
          when: { op: 'updated', field: 'stage', equals: 'meeting' },
        },
      }),
    );
  const count = (table: string): number => Number(d.rows(`SELECT count(*) AS n FROM ${table}`)[0]?.['n']);
  const isQuiet = (): boolean =>
    d.rows("SELECT 1 FROM occurrences WHERE state IN ('due', 'running')").length === 0 &&
    d.rows("SELECT 1 FROM runs WHERE state IN ('queued', 'running')").length === 0;
  const pass = async (minutes: number): Promise<void> => {
    for (let minute = 0; minute < minutes; minute++) {
      await d.waited(MINUTE_MS);
      await until('nothing is under way', isQuiet, MINUTE_MS);
    }
  };
  // The parts that are not of the core begin in the first minutes, and each trigger looks where its tracker stands.
  await pass(5);
  const asked = (): number => d.script.seen.length;
  const [requests, runs, usage, revisions] = [
    asked(),
    count('runs'),
    count('usage'),
    count('record_history'),
  ];
  const from = d.host.clock.now();
  await pass(60);
  sayMetric(t, 'idle.tracker_calls', asked() - requests + count('usage') - usage);
  assert.ok(d.host.clock.now() - from >= 60 * MINUTE_MS);
  assert.deepEqual(
    [asked(), count('runs'), count('usage'), count('record_history')],
    [requests, runs, usage, revisions],
  );

  // They were awake all that time: one row that the owner moves starts each of them, and it reaches the sheet.
  await edits(d, 'Firm 2', { stage: 'meeting' });
  const begun = (): number =>
    d.rows("SELECT DISTINCT automation FROM occurrences WHERE automation LIKE 'watch-%'").length;
  await until('each automation has seen the change', () => begun() === AUTOMATIONS, MINUTE_MS);
  await until('the sheet has it', () => d.rows('SELECT 1 FROM doc_edits').length > 0, MINUTE_MS);
});
