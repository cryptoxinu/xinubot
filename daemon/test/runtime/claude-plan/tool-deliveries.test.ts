import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolDeliveries } from '../../../src/runtime/tool-deliveries.ts';

// @anthropic-ai/claude-agent-sdk 0.3.358, package/sdk.mjs:135 sets requestId from the
// incoming MCP message id. Line 142 registers the supplied handler and executeToolHandler
// passes it the parsed arguments and that extra object. This is a connection's request id,
// not the model's tool_use_id. No id proves nothing about an earlier invocation.
test('claude.delivery: missing ids are independent and a reused id belongs to the new turn', async () => {
  let n = 0;
  const calls = new ToolDeliveries<number>();
  const run = (id: unknown) => calls.run(id, 'read', {}, () => Promise.resolve(++n));
  calls.begin();
  assert.equal(await run(undefined), 1);
  assert.equal(await run(undefined), 2);
  const first = run(0);
  assert.equal(run(0), first);
  assert.equal(await first, 3);
  calls.end();
  assert.equal(run(0), null);
  calls.begin();
  assert.equal(await run(0), 4);
  const other = new ToolDeliveries<number>();
  other.begin();
  assert.equal(await other.run(0, 'read', {}, () => Promise.resolve(++n)), 5);
});
