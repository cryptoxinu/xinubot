import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels, ToolOutcome } from '../../../src/runtime/claude-plan/contracts.ts';
import { buildToolServer, mcpName, type ToolHost } from '../../../src/runtime/claude-plan/tool-server.ts';
import { FakeExecutor, MarkingRedactor, fakeRun } from '../../support/fake-runtime-deps.ts';

const labels = (over: Partial<Labels> = {}): Labels => ({
  spaces: ['home'],
  private: false,
  untrusted: false,
  privateSources: [],
  ...over,
});

const okResult = (text: string, over: Partial<Labels> = {}): ToolOutcome => ({
  status: 'ok',
  result: { text, origin: 'owner', labels: labels(over) },
});

interface Events {
  tool: { tool: string; status: 'ok' | 'denied' | 'error' }[];
  approvals: string[];
  withheld: string[];
}

function wire(onCall: (c: { tool: string }) => ToolOutcome, over: Partial<ToolHost> = {}) {
  const events: Events = { tool: [], approvals: [], withheld: [] };
  const executor = new FakeExecutor(['files', 'tool_search'], onCall);
  const redactor = new MarkingRedactor();
  const host: ToolHost = {
    run: () => fakeRun(),
    executor,
    redactor,
    mayTrain: false,
    signal: new AbortController().signal,
    onToolEvent: (e) => events.tool.push(e),
    onNeedsApproval: (a) => events.approvals.push(a),
    onPrivateWithheld: (t) => events.withheld.push(t),
    ...over,
  };
  const { server, expected } = buildToolServer(executor.toolset(), host);
  return { server, expected, events, redactor, executor };
}

test('claude-plan.tool-server: exposes exactly the Xinu tools under mcp__xinu__ names, marked destructive', () => {
  const { server, expected } = wire(() => okResult('x'));
  assert.deepEqual(expected, [mcpName('files'), mcpName('tool_search')]);
  assert.equal(server.name, 'xinu');
  assert.equal(server.alwaysLoad, true);
  assert.deepEqual(
    server.tools.map((t) => t.name),
    ['files', 'tool_search'],
  );
  for (const t of server.tools)
    assert.deepEqual(t.annotations, { readOnlyHint: false, destructiveHint: true });
});

test('claude-plan.tool-server: an ok result is redacted at the provider boundary before it is returned', async () => {
  const { server, events, redactor } = wire(() => okResult('the answer'));
  const out = await server.tools[0]!.handler({ operation: 'read', args: { path: '/x' } });
  assert.deepEqual(out, { content: [{ type: 'text', text: '[provider]the answer' }] });
  assert.deepEqual(events.tool, [{ tool: 'files', status: 'ok' }]);
  assert.deepEqual(redactor.places, ['provider'], 'redaction ran once, at the provider boundary');
});

test('claude-plan.tool-server: routes operation and args through to the one executor', async () => {
  const { server, executor } = wire(() => okResult('x'));
  await server.tools[0]!.handler({ operation: 'write', args: { path: '/a', body: 'hi' } });
  assert.deepEqual(executor.calls, [{ tool: 'files', operation: 'write', args: { path: '/a', body: 'hi' } }]);
});

test('claude-plan.tool-server: a private result is withheld when the provider may train (R-114)', async () => {
  const { server, events, redactor } = wire(() => okResult('secret', { private: true }), { mayTrain: true });
  const out = await server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.equal(out.isError, true);
  assert.deepEqual(out.content, [{ type: 'text', text: 'provider_not_allowed' }]);
  assert.deepEqual(events.withheld, ['files'], 'the run is told a private result was withheld');
  assert.deepEqual(events.tool, [{ tool: 'files', status: 'denied' }]);
  assert.deepEqual(redactor.places, [], 'a withheld private result is never redacted and returned');
});

test('claude-plan.tool-server: a private result is allowed through when the provider does not train', async () => {
  const { server, events } = wire(() => okResult('secret', { private: true }), { mayTrain: false });
  const out = await server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.deepEqual(out, { content: [{ type: 'text', text: '[provider]secret' }] });
  assert.deepEqual(events.tool, [{ tool: 'files', status: 'ok' }]);
});

test('claude-plan.tool-server: a policy block is returned as an error, not thrown', async () => {
  const { server, events } = wire(() => ({ status: 'blocked', message: 'not allowed here' }));
  const out = await server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.equal(out.isError, true);
  assert.deepEqual(out.content, [{ type: 'text', text: 'policy_blocked: not allowed here' }]);
  assert.deepEqual(events.tool, [{ tool: 'files', status: 'denied' }]);
});

test('claude-plan.tool-server: a needs-approval outcome pauses the turn and names the action', async () => {
  const { server, events } = wire(() => ({ status: 'needs_approval', actionId: 'act-7' }));
  const out = await server.tools[0]!.handler({ operation: 'write', args: {} });
  assert.equal(out.isError, true);
  assert.deepEqual(out.content, [{ type: 'text', text: 'needs_approval' }]);
  assert.deepEqual(events.approvals, ['act-7']);
  assert.deepEqual(events.tool, [{ tool: 'files', status: 'denied' }]);
});

test('claude-plan.tool-server: an executor error returns its code; an executor throw is a tool failure', async () => {
  const err = wire(() => ({ status: 'error', code: 'provider_error', message: 'boom' }));
  const outErr = await err.server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.deepEqual(outErr, { content: [{ type: 'text', text: 'provider_error' }], isError: true });
  assert.deepEqual(err.events.tool, [{ tool: 'files', status: 'error' }]);

  const thrown = wire(() => {
    throw new Error('unexpected');
  });
  const outThrown = await thrown.server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.deepEqual(outThrown, { content: [{ type: 'text', text: 'tool_failed' }], isError: true });
  assert.deepEqual(thrown.events.tool, [{ tool: 'files', status: 'error' }]);
});
