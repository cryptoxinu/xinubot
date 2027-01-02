import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BY_CODE, stepsFile } from '../../../daemon/src/tasks/learned/book.ts';
import { isOfTaught } from '../../src/tasks/play.ts';
import { provesChecker } from './prove.ts';

test('tasks.taught.changes: a way that code has proved is no change of the task, and all else beside it is one', () => {
  const folder = 'bots/primary/skills/trip-search';
  const way = stepsFile(folder, 'https://rondo.example.net');
  // A task that all bots have lies in a folder of its own.
  for (const path of [way, stepsFile('skills/trip-search', 'https://rondo.example.net')])
    assert.equal(isOfTaught({ path, actor: BY_CODE }), false, path);
  assert.equal(isOfTaught({ path: `${folder}/task.json`, actor: 'system:seed' }), false);
  for (const change of [
    { path: way, actor: 'bot:primary' },
    { path: `${folder}/task.json`, actor: BY_CODE },
    { path: `${folder}/SKILL.md`, actor: BY_CODE },
    { path: `${folder}/task.json`, actor: 'owner' },
    { path: 'bots/primary/corrections.md', actor: 'bot:primary' },
  ])
    assert.equal(isOfTaught(change), true, `${change.actor} ${change.path}`);
});

const missing_tool = /^missing_tool$/;
provesChecker('K49', {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /paid_source/, wrong_value: /finding/ },
  missing_tool,
});
provesChecker('K50', {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /finding|cites_unread/ },
  ...{ wrong_value: /finding/, missing_tool },
});
