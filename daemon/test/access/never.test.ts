import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PRESENT } from '../../src/access/rows.ts';
import { registerFacts } from '../../src/policy/index.ts';
import { RECIPIENT_KINDS } from '../../src/policy/types.ts';
import type { ActionFacts } from '../../src/tools/types.ts';
import type { Call } from '../fakes/fixture-tools.ts';
import { chatHouse } from '../house/support/chat.ts';
import { prt } from '../house/support/fake-house.ts';
import { fakeServer } from '../fakes/mcp-server.ts';
import { botsStart } from '../support/bots-start.ts';
import { manifests, turnOn, wireAccess } from '../support/full-access.ts';
import { mcpStart } from '../support/mcp-start.ts';
import { changesStart } from '../support/policy-changes.ts';
import { ruleIds } from '../support/policy-table.ts';
import { codeIs } from '../support/temp-store.ts';

const ADA: JsonObject = {
  ...{ slug: 'ada', spaces: ['work'], name: 'Ada', soul: 'Ada reads.\n', reason: 'The owner asked' },
  tools: ['fixture_send'],
};
/** The list of this build with everything on that the owner can turn on, and the real tools behind the calls. */
const LISTS = manifests(PRESENT);

test('manifest.never_real: a new bot is made by the owner alone', async (t) => {
  const b = await botsStart(t, (h) => wireAccess(h, LISTS));
  turnOn(b, RECIPIENT_KINDS, PRESENT);
  for (const mode of ['ask', 'run_everything']) {
    const w = await b.atWork({ mode });
    const { decision } = await b.create(w, ADA, null);
    assert.deepEqual([decision.answer, decision.floor, decision.choices], ['ask', false, ['once', 'deny']]);
    await w.end();
  }
  assert.equal(
    b.read((r) => b.port('roster').find(r, 'ada')),
    null,
  );
});

test('manifest.never_real: what moves at home asks, and a lock is refused by the house itself', async (t) => {
  let call: Call | undefined;
  await t.test('what the tool of the house says of it', async (t) => {
    const h = await chatHouse(t, (d) =>
      d
        .has(1, { name: 'Kitchen lamp', kind: 'light', told: { power: 'on' }, room: 'Kitchen' })
        .has(4, { name: 'Front door', kind: 'lock', told: { lock: 'locked' }, room: 'Hall' }),
    );
    const args = { parts: [prt(1)], ability: 'power', value: 'off' };
    const ctx = h.ctxOf(h.wrote('turn off the kitchen lamp').runId);
    const facts = (await h.tool.facts?.('act', args, ctx)) as ActionFacts;
    call = {
      ...{ tool: 'house', operation: 'act', effect: h.effectOf('act', args, ctx) as Call['effect'] },
      ...facts,
    };
    assert.equal(call.effect, 'external_effect');
    const open = { parts: [prt(4)], ability: 'lock', value: 'unlocked' };
    await assert.rejects(async () => h.tool.facts?.('act', open, ctx), codeIs('house_refused'));
  });
  const { p } = await changesStart(t, (h) => {
    wireAccess(h, LISTS);
    // As its module does.
    registerFacts('house', '*', []);
  });
  turnOn(p, RECIPIENT_KINDS, PRESENT);
  const w = await p.atWork();
  const d = await p.judge(w.ctx, call ?? assert.fail());
  assert.deepEqual([d.answer, ruleIds(d)], ['ask', ['mode.ask']], 'as without full access');
});

test('manifest.never_real: a tool of an outside service asks until the owner has said "Always" to it', async (t) => {
  const x = await mcpStart(t, {
    wire(h) {
      wireAccess(h, LISTS);
      h.provide('egressProxy', {} as never);
    },
  });
  const server = fakeServer(x.web, {
    tools: [{ name: 'make_task', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }],
  });
  await x.ready(server);
  turnOn(x, RECIPIENT_KINDS, PRESENT);
  const make = 'mcp:tasks:make_task';
  const w = await x.atWork();
  const asked = await x.call(w, make, { q: 'a' });
  assert.ok(x.card(x.actionOf(asked).id).body.choices.includes('always'));
  assert.equal(server.calls.length, 0);
  assert.equal((await x.answer(w, asked, 'always')).isError, false);
  await w.end();
  const next = await x.atWork({ thread: x.thread() });
  assert.equal((await x.call(next, make, { q: 'b' })).isError, false);
  assert.equal(server.calls.length, 2, 'its own "Always" holds beside full access');
});
