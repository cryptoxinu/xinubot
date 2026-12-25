import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOOL_ORDER } from '../../../daemon/src/tools/tool-order.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { SENTENCES, passed, table, tokensOf } from '../../live/skills/find.ts';
import { PLANNED_NAMES, requestTools } from '../../live/skills/tools.ts';
import { askScripted, load, perfect } from './scripted-model.ts';

test('skills.live_set: a model that finds each skill passes, and what it gets is the prompt that ships', async (t) => {
  const { report, calls } = await askScripted(t, SENTENCES, perfect);
  assert.equal(passed(report), true, table([report]));
  assert.deepEqual([report.asked, report.right, report.quiet], [64, report.meant, report.none]);
  assert.equal(calls.length, 64);
  for (const c of calls.slice(0, 1)) {
    const { tools } = JSON.parse(c.body) as { tools: { name: string; description: string }[] };
    assert.deepEqual(
      tools.map((x) => x.name),
      [...TOOL_ORDER],
    );
    assert.ok(
      tools.every((x) => x.description.length > 20),
      'each says what it is for',
    );
  }
  assert.ok(calls.every((c) => c.body.includes('Ways to do things, written for you')));
  assert.ok(calls.some((c) => c.body.includes('Perhaps meant: award-fares')));
  console.log(`the live set sends about ${await tokensOf()} tokens to each model`);
});

test('skills.live_tools: a tool that is built is shown as it is, and no longer from the list of planned ones', async (t) => {
  const { host } = await wholeDaemon(t, []);
  const real = new Map(
    host
      .port('toolRegistry')
      .all()
      .map((x) => [x.name, x]),
  );
  assert.deepEqual(
    PLANNED_NAMES.filter((name) => real.has(name)),
    [],
  );
  for (const shown of requestTools()) {
    const tool = real.get(shown.name);
    if (tool === undefined) continue;
    assert.equal(shown.description, tool.description, shown.name);
    assert.deepEqual(Object.keys(shown.operations), Object.keys(tool.operations), shown.name);
  }
});

test('skills.live_set: wrong skills, loads that nobody asked for and a missing answer fail', async (t) => {
  const wrong = await askScripted(t, SENTENCES, (s, i) => (i < 6 ? load('no-such') : perfect(s)));
  assert.deepEqual([wrong.report.another, passed(wrong.report)], [6, false]);
  const eager = await askScripted(t, SENTENCES, (s) => load(s.find ?? 'travel-planning'));
  assert.deepEqual([eager.report.quiet, passed(eager.report)], [0, false]);
  const broke = await askScripted(t, SENTENCES, perfect, { cap: 0.05 });
  assert.ok(broke.report.trouble !== undefined && broke.report.asked < 64);
  assert.equal(passed(broke.report), false);
});
