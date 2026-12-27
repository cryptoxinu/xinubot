import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerFacts } from '../../src/policy/index.ts';
import { mcp, read } from '../fakes/fixture-tools.ts';
import { policyStart } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';

test('github.tools: the fixed limit follows children and handoffs even without a live automation', async (t) => {
  const names = ['ask_owner', 'send_card', 'vault_catch', 'tool_search', 'github', 'spawn_task'];
  const p = await policyStart(t, {
    wire() {
      for (const name of names) registerFacts(name, '*', []);
    },
  });
  const { run } = await p.atWork();
  const child = p.child(run.id);
  const handoff = p.child(child);
  p.tx((tx) => {
    tx.prepare(
      "UPDATE runs SET source = 'automation', automation = 'notice', link_tools = '[]' WHERE id = ?",
    ).run([run.id]);
    tx.prepare("UPDATE runs SET source = 'bot', link = 'spawn', link_tools = ? WHERE id = ?").run([
      JSON.stringify(['fixture_read.read', 'mcp:tickets']),
      child,
    ]);
    tx.prepare("UPDATE runs SET source = 'bot', link = 'handoff', root_id = id WHERE id = ?").run([handoff]);
  });
  const calls = [
    read(),
    mcp(p.server, {}, { effect: 'read' }),
    ...names.map((tool) => ({ ...read(), tool })),
  ];
  for (const id of [run.id, child, handoff]) {
    for (const call of calls) {
      const decision = await p.judge({ run: p.run(id) }, call);
      assert.deepEqual([decision.answer, ruleIds(decision)], ['block', ['automation_tools']], call.tool);
    }
  }
});
