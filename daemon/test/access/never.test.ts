import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PRESENT } from '../../src/access/rows.ts';
import { signedTool } from '../../src/mcp/rows.ts';
import { registerFacts } from '../../src/policy/index.ts';
import { RECIPIENT_KINDS } from '../../src/policy/types.ts';
import type { ActionFacts } from '../../src/tools/types.ts';
import type { Call } from '../fakes/fixture-tools.ts';
import { chatHouse } from '../house/support/chat.ts';
import { prt } from '../house/support/fake-house.ts';
import { fakeServer } from '../fakes/mcp-server.ts';
import { botsStart } from '../support/bots-start.ts';
import { manifests, turnOn, wireAccess } from '../support/full-access.ts';
import { mcpStart, withTool } from '../support/mcp-start.ts';
import { changesStart, confirm, stage } from '../support/policy-changes.ts';
import { TAINTED } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';

const ADA: JsonObject = {
  ...{ slug: 'ada', spaces: ['work'], name: 'Ada', soul: 'Ada reads.\n', reason: 'The owner asked' },
  tools: ['fixture_send'],
};
/** The list of this build with everything on that the owner can turn on, and the real tools behind the calls. */
const LISTS = manifests(PRESENT);
/** The same act as the bot's own idea: the house has not said that the owner ordered it. */
const ownIdea = (c: Call): Call => {
  const target = Object.fromEntries(Object.entries(c.target).filter(([name]) => name !== 'ordered'));
  return { ...c, target };
};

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

test("manifest.never_real: what moves at home goes on the owner's order or asks, and a lock always waits for its signature", async (t) => {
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
    assert.equal(h.effectOf('act', open, ctx), 'internal_write', 'it makes a card and goes nowhere');
    assert.equal((await h.calls('act', open, { runId: ctx.runId })).json['asked'], true);
    assert.deepEqual(
      h.driver.asked.filter((a) => a.startsWith('act')),
      [],
    );
  });
  const { p } = await changesStart(t, (h) => {
    wireAccess(h, LISTS);
    // As its module does.
    registerFacts('house', '*', []);
  });
  turnOn(p, RECIPIENT_KINDS, PRESENT);
  const w = await p.atWork();
  const ordered = call ?? assert.fail();
  const goes = await p.judge(w.ctx, ordered);
  assert.deepEqual([goes.answer, ruleIds(goes)], ['allow', ['free.home']]);
  const d = await p.judge(w.ctx, ownIdea(ordered));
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

test('manifest.never_real: the mode of a bot lets a tool of an outside service go until the chat has read something', async (t) => {
  const x = await mcpStart(t, {
    wire(h) {
      wireAccess(h, LISTS);
      h.provide('egressProxy', {} as never);
    },
  });
  const server = fakeServer(x.web, { tools: [{ name: 'post_message' }, { name: 'find_task' }] });
  await x.ready(server, { change: withTool('find_task', { effect: 'read' }) });
  turnOn(x, RECIPIENT_KINDS, PRESENT);
  const post = 'mcp:tasks:post_message';
  // Its name says that it writes to people, so the sheet has it off, and no mode opens what the owner signed as off.
  const { setting, ...unset } =
    x.read((r) => signedTool(r, 'tasks', 'post_message')) ?? assert.fail('it is not signed');
  assert.equal(setting, 'block');
  const before = await x.atWork({ thread: x.thread(), mode: 'run_everything' });
  assert.equal((await x.call(before, post)).code, 'not_found');
  assert.equal(server.calls.length, 0);
  await before.end();
  await confirm(x, await stage(x, { kind: 'thing_setting', key: post, value: unset }));
  await x.rest();
  const w = await x.atWork({ thread: x.thread(), mode: 'run_everything' });
  assert.equal((await x.call(w, post)).isError, false);
  assert.equal(server.calls.length, 1, 'nobody has said "Always" to it');
  x.taint(w, TAINTED);
  assert.equal(x.actionOf(await x.call(w, post)).state, 'proposed');
  await w.end();
  const asks = await x.atWork({ thread: x.thread() });
  assert.equal((await x.call(asks, 'mcp:tasks:find_task')).isError, false);
  assert.equal(server.calls.length, 2, 'one that only reads goes in every mode');
  assert.equal(x.actionOf(await x.call(asks, post)).state, 'proposed');
  assert.equal(server.calls.length, 2);
});

test('manifest.never_real: the heating within its limits and a lock that closes go by the order or the mode, and more heat waits for a signature', async (t) => {
  const calls: Call[] = [];
  await t.test('what the tool of the house says of them', async (t) => {
    const h = await chatHouse(t, (d) =>
      d
        .has(3, { name: 'Heating', kind: 'thermostat', told: { target: 200 }, room: 'Hall' })
        .has(4, { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' }, room: 'Hall' }),
    );
    h.runsEverything();
    const ctx = h.ctxOf(h.wrote('make it warmer and lock up').runId);
    const warmer = { parts: [prt(3)], ability: 'target', value: 220 };
    const lock = { parts: [prt(4)], ability: 'lock', value: 'locked' };
    for (const args of [warmer, lock]) {
      const facts = (await h.tool.facts?.('act', args, ctx)) as ActionFacts;
      const effect = h.effectOf('act', args, ctx) as Call['effect'];
      assert.equal(effect, 'external_effect');
      calls.push({ ...{ tool: 'house', operation: 'act', effect }, ...facts });
    }
    const hot = { ...warmer, value: 280 };
    assert.equal(h.effectOf('act', hot, ctx), 'internal_write', 'it makes a card and goes nowhere');
    assert.equal((await h.calls('act', hot, { runId: ctx.runId })).json['asked'], true);
    assert.deepEqual(
      h.driver.asked.filter((a) => a.startsWith('act')),
      [],
    );
  });
  const { p } = await changesStart(t, (h) => {
    wireAccess(h, LISTS);
    registerFacts('house', '*', []);
  });
  turnOn(p, RECIPIENT_KINDS, PRESENT);
  const w = await p.atWork({ mode: 'run_everything' });
  assert.equal(calls.length, 2);
  for (const call of calls) {
    // What the owner has ordered at home is done, whatever else the talk has read (R-709).
    for (const more of [{}, { labels: TAINTED }]) {
      const d = await p.judge(w.ctx, call, more);
      assert.deepEqual([d.answer, ruleIds(d)], ['allow', ['free.home']]);
    }
    const d = await p.judge(w.ctx, ownIdea(call));
    assert.deepEqual([d.answer, ruleIds(d)], ['allow', ['mode.run_everything']]);
    const later = await p.judge(w.ctx, ownIdea(call), { labels: TAINTED });
    assert.equal(later.answer, 'ask', 'after text from outside');
  }
  p.tx((t) => t.prepare('UPDATE runs SET attended = 0 WHERE id = ?').run([w.run.id]));
  for (const call of calls) assert.equal((await p.judge(w.ctx, call)).answer, 'ask', 'nobody is there');
});
