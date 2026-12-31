import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AnsweringParts, answeringTool } from '../../src/answering/tool.ts';
import { rowOf, wordsFault } from '../../src/tools/not-yet.ts';
import type { ToolContext } from '../../src/tools/types.ts';

test('answers.no_way: an account without conversations is offered no draft, since nothing can write one there', async () => {
  const account = { id: 'acc_1', kind: 'calendar', label: 'Calendar' };
  const parts = { contextOf: () => ({ account: () => account }) } as unknown as AnsweringParts;
  const tool = answeringTool(parts);
  const ctx = { runId: 'run_1', threadId: 'thr_1', bot: 'primary', space: 'work' };
  const args = { aim: 'Dana hears where the key is', thread: { channel: 'mail', account: account.id } };
  const { isError, notYet = '' } = await tool.run('start', args, ctx as unknown as ToolContext);
  assert.deepEqual([isError, notYet], [true, 'channel']);
  const said = rowOf(tool, notYet) ?? assert.fail('there is no such row');
  assert.equal(wordsFault(said), null);
  assert.doesNotMatch(`${said.what} ${said.nearest ?? ''}`, /draft/);
  assert.match(said.nearest ?? '', /text here to copy/);
});
