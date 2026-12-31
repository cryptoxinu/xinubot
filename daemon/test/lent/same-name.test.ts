import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STEPS } from '../../src/lent/hands.ts';
import type { Loan } from '../../src/lent/loans.ts';
import { type LentToolParts, lentTool } from '../../src/lent/tool.ts';
import { inMac } from '../../src/lent/words.ts';
import type { ActionFacts, Operation, ToolContext, ToolResult } from '../../src/tools/types.ts';

const [FIRST, SECOND] = [1, 2].map((n) => `dev_${String(n).padStart(26, '0')}`) as [string, string];
const NAME = 'The laptop';
const DONE: ToolResult = {
  content: [{ type: 'text', text: 'pressed' }],
  origin: 'system',
  labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
};

test('lent.same_name: a step goes to the Mac that was signed for, and to no other of that name', async () => {
  const pressed: string[] = [];
  const hand = (_: string, __: unknown, ctx: ToolContext): Promise<ToolResult> => {
    pressed.push(Buffer.from(ctx.approved?.payload ?? []).toString());
    return Promise.resolve(DONE);
  };
  const loan = {
    runId: 'run_1',
    mac: { id: SECOND, name: NAME },
    wish: { see: 'screen' },
  } as unknown as Loan;
  const step: Operation = { schema: {}, effect: 'read', labels: 'per_result' };
  const tool = lentTool({
    loans: { mine: () => loan, of: () => loan },
    hands: { operations: Object.fromEntries(STEPS.map((op) => [op, step])), toolFor: () => ({ run: hand }) },
  } as unknown as LentToolParts);
  const press = (nodeId: string): Promise<ToolResult> =>
    tool.run('act', { step: 'click' }, {
      runId: 'run_1',
      approved: { target: { nodeId }, payload: Buffer.from(`${inMac(NAME)}Send the report`) },
    } as unknown as ToolContext);

  const refused = await press(FIRST);
  assert.deepEqual([refused.isError, refused.applied, pressed], [true, false, []]);
  assert.match(JSON.stringify(refused.content), /meant for another Mac/);
  assert.equal(await press(SECOND), DONE);
  assert.deepEqual(pressed, ['Send the report']);
});

test('lent.asked_step: what a rule asks about says which Mac it is for, and goes on there after the yes', async () => {
  const opened: string[] = [];
  const at = (id: string): Loan =>
    ({ runId: 'run_1', mac: { id, name: NAME }, wish: { see: 'screen' } }) as unknown as Loan;
  let loan = at(SECOND);
  const step: Operation = { schema: {}, effect: 'read', labels: 'per_result' };
  // What `computer` says of a program that it opens without asking by itself: nothing of where.
  const plain: ActionFacts = {
    ...{ subject: null, risks: [], account: null, machine: 'mac', target: {} },
    payload: Buffer.from('open'),
  };
  const inner = {
    facts: () => Promise.resolve(plain),
    run: (_: string, __: unknown, ctx: ToolContext): Promise<ToolResult> => {
      opened.push(Buffer.from(ctx.approved?.payload ?? []).toString());
      return Promise.resolve(DONE);
    },
  };
  const tool = lentTool({
    loans: { mine: () => loan, of: () => loan },
    hands: { operations: Object.fromEntries(STEPS.map((op) => [op, step])), toolFor: () => inner },
  } as unknown as LentToolParts);
  const args = { program: 'Stock' };
  const ctx = { runId: 'run_1' } as unknown as ToolContext;
  const approved = await tool.facts?.('open', args, ctx);
  assert.ok(approved !== undefined);
  assert.equal(approved.target['nodeId'], SECOND);
  assert.equal(Buffer.from(approved.payload).toString(), `${inMac(NAME)}open`);

  const open = (): Promise<ToolResult> => tool.run('open', args, { ...ctx, approved } as ToolContext);
  assert.equal(await open(), DONE);
  assert.deepEqual(opened, ['open']);
  loan = at(FIRST);
  const refused = await open();
  assert.deepEqual([refused.isError, refused.applied, opened], [true, false, ['open']]);
});
