import assert from 'node:assert/strict';
import { test } from 'node:test';
import { table } from '../../live/skills/find.ts';
import { REQUESTS, picked, taskSkills } from '../../live/tasks/pick.ts';
import { askScripted, load, perfect, talk } from '../skills/scripted-model.ts';

const skills = taskSkills();

test('tasks.live_set: a model that picks each task passes, and it reads the line of each task', async (t) => {
  const { report, calls } = await askScripted(t, REQUESTS, perfect, { skills });
  assert.deepEqual([report.asked, report.meant, report.none], [100, 50, 50]);
  assert.equal(picked(report), true, table([report], picked));
  for (const { name, about } of skills)
    assert.ok(
      calls.every((c) => c.body.includes(name) && c.body.includes(about.when[0] ?? '-')),
      name,
    );
});

test('tasks.live_set: three requests missed, or two that start a task without need, fail', async (t) => {
  const missing = new Set(REQUESTS.filter((r) => r.find !== null).slice(0, 3));
  const lazy = await askScripted(t, REQUESTS, (s) => (missing.has(s) ? talk : perfect(s)), { skills });
  assert.deepEqual([lazy.report.right, picked(lazy.report)], [47, false]);
  const eager = new Set(REQUESTS.filter((r) => r.find === null).slice(0, 2));
  const busy = await askScripted(t, REQUESTS, (s) => (eager.has(s) ? load('gift') : perfect(s)), { skills });
  assert.deepEqual([busy.report.quiet, picked(busy.report)], [48, false]);
});
