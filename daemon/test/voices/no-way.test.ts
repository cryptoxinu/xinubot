import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rowOf, wordsFault } from '../../src/tools/not-yet.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { NoWay, type Pipeline } from '../../src/voices/pipeline.ts';
import { draftTool } from '../../src/voices/tool.ts';

const CTX = { runId: 'run_1', stepId: 'stp_1', threadId: 'thr_1', bot: 'primary', space: 'work' };
const toolThatFails = (row: 'channel' | 'account' | 'thread') => {
  const pipeline = { draft: () => Promise.reject(new NoWay(row)) } as unknown as Pipeline;
  return draftTool({ store: () => assert.fail('nothing is stored'), pipeline: () => pipeline });
};

test('voice.no_way: a channel without its part is said to be off, and never that this version cannot write there', async () => {
  for (const row of ['channel', 'thread'] as const) {
    const tool = toolThatFails(row);
    const args = { channel: 'text', recipients: [{ handle: '+12125550101' }], brief: 'I am late' };
    const { isError, notYet = '' } = await tool.run('draft', args, CTX as unknown as ToolContext);
    assert.deepEqual([isError, notYet], [true, row]);
    const said = rowOf(tool, notYet) ?? assert.fail('there is no such row');
    assert.deepEqual([said.kind, said.lane, wordsFault(said)], ['needs_you', undefined, null]);
    assert.match(said.what, /part of Xinu Bot .* is off/);
    assert.doesNotMatch(said.what, /this version|no text/);
    // With its channel off it can write no new message there either.
    assert.match(said.nearest ?? '', /text here to copy/);
  }
});
