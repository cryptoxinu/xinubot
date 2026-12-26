/**
 * The in-process MCP server for a Claude-plan session: it offers exactly the Xinu tools, routes each handler through the
 * one executor (`Called`), redacts at the provider boundary, withholds a private result from a training provider, ends
 * the turn on a wait, and never throws out of a handler.
 */
import '../../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { LeaseLost } from '../../../src/engine/types.ts';
import {
  type ToolDescriptor,
  type ToolHost,
  type ToolReport,
  buildToolServer,
  mcpName,
} from '../../../src/runtime/claude-plan/tool-server.ts';
import type { Called } from '../../../src/tools/types.ts';
import {
  FakeExecutor,
  HOME,
  MarkingRedactor,
  fakeRunContext,
  okCalled,
} from '../../support/fake-runtime-deps.ts';

const PRIVATE: Labels = { spaces: ['home'], private: true, untrusted: false, privateSources: [] };
const descriptors = (names: string[]): ToolDescriptor[] =>
  names.map((name) => ({ name, description: `the ${name} tool`, parameters: { type: 'object' } }));

function wire(onCall: (c: unknown, stepId: string) => Called, over: Partial<ToolHost> = {}) {
  const started: { callId: string; name: string; summary: string }[] = [];
  const finished: ToolReport[] = [];
  const fatals: unknown[] = [];
  const executor = new FakeExecutor(onCall);
  const redactor = new MarkingRedactor();
  const { ctx } = fakeRunContext({});
  let n = 0;
  const host: ToolHost = {
    run: () => ctx,
    executor,
    redactor,
    mayTrain: false,
    maySee: () => true,
    nextCallId: () => `c-${(n += 1)}`,
    onStarted: (callId, name, summary) => started.push({ callId, name, summary }),
    onFinished: (r) => finished.push(r),
    fatal: (e) => fatals.push(e),
    ...over,
  };
  const { server, expected } = buildToolServer(descriptors(['files', 'tool_search']), host);
  // buildToolServer redacts each tool's description and parameters at the provider
  // boundary (N6); forget those build-time marks so per-call assertions below count
  // only the redaction of the call's own result.
  redactor.places.length = 0;
  return { server, expected, started, finished, fatals, redactor, executor };
}

test('tool-server exposes exactly the Xinu tools under mcp__xinu__ names, marked destructive', () => {
  const { server, expected } = wire((_, stepId) => okCalled(stepId, 'x'));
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

test('an ok result is redacted at the provider boundary, with started then finished', async () => {
  const { server, started, finished, redactor } = wire((_, stepId) => okCalled(stepId, 'the answer'));
  const out = await server.tools[0]!.handler({ operation: 'read', args: { path: '/x' } });
  assert.deepEqual(out, { content: [{ type: 'text', text: '[provider]the answer' }] });
  assert.deepEqual(redactor.places, ['provider']);
  assert.equal(started.length, 1);
  assert.equal(started[0]?.name, 'files');
  assert.equal(finished[0]?.outcome, 'ok');
});

test('the operation and args are routed to the one executor, op last', async () => {
  const { server, executor } = wire((_, stepId) => okCalled(stepId, 'x'));
  await server.tools[0]!.handler({ operation: 'write', args: { path: '/a', body: 'hi' } });
  assert.equal(executor.calls.length, 1);
  assert.equal(executor.calls[0]?.name, 'files');
  assert.deepEqual(executor.calls[0]?.args, { path: '/a', body: 'hi', op: 'write' });
  assert.equal(executor.calls[0]?.id, 'c-1');
});

test('a call in the native flat form is routed with its operation, not op "" (N5)', async () => {
  const { server, executor } = wire((_, stepId) => okCalled(stepId, 'x'));
  await server.tools[0]!.handler({ op: 'read', path: '/x' });
  assert.deepEqual(executor.calls[0]?.args, { path: '/x', op: 'read' });
});

test('an op field inside the wrapper args cannot shadow the real operation (§5.2)', async () => {
  const { server, executor } = wire((_, stepId) => okCalled(stepId, 'x'));
  await server.tools[0]!.handler({ operation: 'read', args: { path: '/x', op: 'delete' } });
  assert.deepEqual(
    executor.calls[0]?.args,
    { path: '/x', op: 'read' },
    'the wrapper operation wins over an op in the args',
  );
});

test('a private result is withheld when the provider may train (R-114)', async () => {
  const { server, finished, redactor } = wire((_, stepId) => okCalled(stepId, 'secret', PRIVATE), {
    mayTrain: true,
  });
  const out = await server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.equal(out.isError, true);
  assert.deepEqual(out.content, [{ type: 'text', text: 'provider_not_allowed' }]);
  assert.equal(finished[0]?.privateWithheld, true);
  assert.equal(finished[0]?.outcome, 'denied');
  assert.deepEqual(redactor.places, [], 'a withheld private result is never redacted and returned');
});

test('a private result is allowed through when the provider does not train', async () => {
  const { server, finished } = wire((_, stepId) => okCalled(stepId, 'secret', PRIVATE), { mayTrain: false });
  const out = await server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.deepEqual(out, { content: [{ type: 'text', text: '[provider]secret' }] });
  assert.equal(finished[0]?.outcome, 'ok');
});

test('a result the space policy forbids this provider is withheld, not returned (N6)', async () => {
  const { server, finished, redactor } = wire((_, stepId) => okCalled(stepId, 'secret'), {
    maySee: () => false,
  });
  const out = await server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.equal(out.isError, true);
  assert.deepEqual(out.content, [{ type: 'text', text: 'provider_not_allowed' }]);
  assert.equal(finished[0]?.privateWithheld, true);
  assert.deepEqual(redactor.places, [], 'a withheld result is never redacted and returned');
});

test('a policy block is returned as an error, not thrown', async () => {
  const blocked: (stepId: string) => Called = (stepId) => ({
    content: [{ type: 'text', text: 'not allowed here' }],
    origin: 'owner',
    labels: HOME,
    stepId,
    code: 'policy_blocked',
  });
  const { server, finished } = wire((_, stepId) => blocked(stepId));
  const out = await server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.equal(out.isError, true);
  assert.equal(out.content[0]?.text, '[provider]not allowed here');
  assert.equal(finished[0]?.outcome, 'denied');
});

test('a wait ends the turn and carries the needs, step and expiry', async () => {
  const expiresAt = 123;
  const { server, finished } = wire((_, stepId) => ({
    content: [],
    origin: 'owner',
    labels: HOME,
    stepId,
    wait: { needs: 'approval', expiresAt },
  }));
  const out = await server.tools[0]!.handler({ operation: 'write', args: {} });
  assert.equal(out.isError, true);
  assert.deepEqual(out.content, [{ type: 'text', text: 'waiting for the owner' }]);
  assert.equal(finished[0]?.wait?.needs, 'approval');
  assert.equal(finished[0]?.wait?.expiresAt, expiresAt);
});

test('an executor error returns its content; an executor throw is a tool failure', async () => {
  const err = wire((_, stepId) => ({
    content: [{ type: 'text', text: 'boom' }],
    origin: 'owner',
    labels: HOME,
    stepId,
    code: 'provider_error',
    isError: true,
  }));
  const outErr = await err.server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.equal(outErr.isError, true);
  assert.equal(outErr.content[0]?.text, '[provider]boom');
  assert.equal(err.finished[0]?.outcome, 'denied');

  const thrown = wire(() => {
    throw new Error('unexpected');
  });
  const outThrown = await thrown.server.tools[0]!.handler({ operation: 'read', args: {} });
  assert.deepEqual(outThrown, { content: [{ type: 'text', text: 'tool_failed' }], isError: true });
  assert.equal(thrown.finished[0]?.outcome, 'error');
});

test('a lost lease is rethrown and the turn is ended, not reported as a tool error (N16)', async () => {
  const lease = new LeaseLost();
  const w = wire(() => {
    throw lease;
  });
  await assert.rejects(
    () => w.server.tools[0]!.handler({ operation: 'read', args: {} }),
    (e) => e === lease,
    'the lost lease propagates instead of becoming a tool_failed result the child could call past',
  );
  assert.deepEqual(w.fatals, [lease], 'the runtime is told to end the turn and close the child');
  assert.equal(w.finished.length, 0, 'a lost lease is not a finished call');
});
