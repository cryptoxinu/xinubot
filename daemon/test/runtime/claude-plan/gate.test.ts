import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolGate } from '../../../src/runtime/claude-plan/gate.ts';

test('claude-plan.gate: a Xinu tool on the expected list is allowed to run', async () => {
  const bypassed: string[] = [];
  const gate = toolGate({ expected: new Set(['mcp__xinu__files']), onBypass: (n) => bypassed.push(n) });
  const result = await gate('mcp__xinu__files', { operation: 'read' });
  assert.deepEqual(result, { behavior: 'allow' });
  assert.deepEqual(bypassed, [], 'an expected tool is never a bypass');
});

test('claude-plan.gate: any other name is denied, interrupts the turn, and is reported as a bypass', async () => {
  const bypassed: string[] = [];
  const gate = toolGate({ expected: new Set(['mcp__xinu__files']), onBypass: (n) => bypassed.push(n) });
  for (const name of ['Bash', 'Read', 'mcp__xinu__files_evil', 'mcp__other__thing']) {
    const result = await gate(name, {});
    assert.equal(result.behavior, 'deny', `${name} is denied`);
    assert.ok(result.behavior === 'deny' && result.interrupt === true, `${name} interrupts the turn`);
  }
  assert.deepEqual(bypassed, ['Bash', 'Read', 'mcp__xinu__files_evil', 'mcp__other__thing']);
});
