import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { FAREFINCH } from '../../../../tools/fixtures/travel-sites/sites.ts';
import { stepsFile } from '../../../src/tasks/learned/book.ts';
import { isRead, readSteps } from '../../../src/tasks/learned/types.ts';
import { noChrome } from '../../support/chrome-lab.ts';
import { playedComputer } from '../../support/computer-line.ts';
import { until } from '../../support/scripted-client.ts';
import { showing } from '../../support/show-day.ts';
import { calls, says } from '../../support/teach-day.ts';
import { ASKS, compares, opens, reads, travelDay } from '../../support/travel-day.ts';

// The first run after "Show me" (rule 102), with a real Chrome on an invented site.

const NAME = 'search-farefinch-example-org';

test(
  'shown-task: code goes the shown way at the first run, a model reads, and the whole way is proved before code goes it alone',
  { skip: noChrome },
  async (t) => {
    const played = playedComputer();
    const d = await travelDay(t, { isTaught: false, swap: played.swap });
    const thread = await d.thread();
    const origin = `https://${FAREFINCH}`;
    const owner = await showing(t, d, played, { origin });
    await owner.fills('Where to', 'Quillmouth');
    await owner.fills('From day', '2026-05-02');
    await owner.fills('To day', '2026-05-05');
    await owner.presses('Search');
    owner.stops();
    await until(() => d.question(thread) !== null, `the question ${d.lines.slice(-8).join('')}`);
    const { id } = d.question(thread) ?? assert.fail();
    await d.phone.change('POST', `/cards/${id}/answer`, { answer: { option: 'Save it' } });
    const file = () =>
      readSteps(d.file(stepsFile('primary', NAME, origin)) ?? assert.fail(d.said(thread).text));
    assert.equal(file().shown, true);
    assert.deepEqual(d.hitsAt(FAREFINCH), [], 'the owner has shown it on another computer');

    const loads = calls('tool_call', {
      ...{ op: 'call', name: 'skill', operation: 'load', args: { name: NAME } as JsonObject },
    });
    const run = await d.asks(
      ...[await d.thread(), ASKS, loads, opens(FAREFINCH)],
      ...[reads(FAREFINCH, 'Flights', { total: 'Total', cabin: 'Cabin' }), compares(), says('Compared.')],
    );
    assert.equal(run.state, 'succeeded', d.heard.at(-1)?.slice(-3000));
    assert.match(d.heard.at(-1) ?? '', /the way the owner has shown it/);
    assert.equal(d.rows('SELECT id FROM task_offers WHERE run_id = ?', run.run).length, 3);
    const results = d.hitsAt(FAREFINCH).filter((path) => path.startsWith('/results'));
    assert.deepEqual(
      results,
      Array.from({ length: 2 }, () => '/results?place=Lisbon&from=2026-03-12&to=2026-03-19'),
      'once as shown, and once more as the proof',
    );
    const proved = file();
    assert.notEqual(proved.provedAt, '');
    assert.equal(proved.shown, undefined);
    assert.ok(proved.steps.some(isRead));
  },
);
