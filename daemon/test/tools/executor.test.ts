import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { EffectNotApplied } from '../../src/engine/module.ts';
import { findSpec } from '../../src/engine/registry.ts';
import { atWork } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { fakeTool, textIn, toolStart, words } from '../support/tool-start.ts';

const outside = (
  does?: Parameters<typeof fakeTool>[1][string]['does'],
): Parameters<typeof fakeTool>[1][string] => ({
  effect: 'external_effect',
  ...(does === undefined ? {} : { does }),
});
const wrapped = (name: string, operation: string, args: Json = {}): Json => ({
  ...{ op: 'call', name, operation, args },
});

test('executor.no_bypass: with a policy that blocks, throws or answers nonsense, no tool runs by any route', async (t) => {
  const tools = [
    fakeTool('reader', { get: {} }),
    fakeTool('writer', { put: { effect: 'internal_write' }, send: outside() }),
    fakeTool('hidden', { get: {}, put: { effect: 'internal_write' }, send: outside() }, { load: 'deferred' }),
    // A function that throws, and a tool that cannot state its facts.
    fakeTool('odd', {
      go: {
        effect: () => {
          throw new Error('no idea');
        },
      },
    }),
  ];
  const nameless = fakeTool('nameless', { go: { effect: () => 'external_effect' } });
  delete nameless.facts;
  const x = await toolStart(t, [...tools, nameless]);
  const answers = {
    blocks: decision('block', { rules: [{ step: 2, ruleId: 'mode.read_only' }] }),
    throws: () => {
      throw new Error('broken');
    },
    'answers nonsense': { ...decision('allow'), answer: 'maybe' as 'allow' },
  };
  for (const [what, answer] of Object.entries(answers))
    await t.test(what, async () => {
      x.policy.usual = answer;
      for (const tool of tools)
        for (const op of Object.keys(tool.operations))
          for (const args of [{ op }, null]) {
            const w = await atWork(x);
            const r = await (args === null
              ? x.call(w.ctx, 'tool_call', wrapped(tool.name, op))
              : x.call(w.ctx, tool.name, args));
            assert.equal(r.code, 'policy_blocked', `${tool.name}.${op}`);
            assert.equal(r.isError, true);
            await w.end();
          }
      const w = await atWork(x);
      assert.equal(
        (await x.call(w.ctx, 'tool_search', { op: 'search', query: 'hidden' })).code,
        'policy_blocked',
      );
      await w.end();
    });
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  const blocked = await x.call(w.ctx, 'nameless', { op: 'go' });
  assert.match(textIn(blocked), /^policy_blocked: .*tool\.no_facts/);
  await w.end();
  assert.deepEqual(
    [...tools, nameless].flatMap((tool) => tool.ran),
    [],
  );
  const states = x.store.readTx((r) => r.prepare('SELECT count(*) AS n FROM actions').get());
  assert.equal(states?.['n'], 0);
});

test('executor.schema_table: what is no call of a tool is refused before the policy, with words the model can use', async (t) => {
  const send = fakeTool('draft_message', {
    draft: { effect: 'internal_write' },
    send: { ...outside(), engineOnly: true },
  });
  const files = fakeTool('files', { read: {} });
  const x = await toolStart(t, [send, files]);
  x.policy.usual = decision('allow');
  const big = 'x'.repeat(256 * 1024);
  const cases: [string, string, Json, string, RegExp][] = [
    ['an unknown tool', 'filez', { op: 'read' }, 'not_found', /tool_search/],
    ['a name that is a sentence', 'please read the file now', { op: 'read' }, 'not_found', /no such tool/],
    ['a name of the language', 'constructor', { op: 'read' }, 'not_found', /no such tool/],
    ['no operation', 'files', {}, 'invalid_argument', /no such operation/],
    ['an unknown operation', 'files', { op: 'toString' }, 'invalid_argument', /no such operation/],
    ['an extra field', 'files', { op: 'read', path: '/' }, 'invalid_argument', /no field "path"/],
    ['a wrong type', 'files', { op: 'read', n: 'two' }, 'invalid_argument', /n must be integer/],
    ['broken JSON', 'files', { invalid: '{"op": "read"' }, 'invalid_argument', /no such operation/],
    ['no object', 'files', 'read', 'invalid_argument', /no such operation/],
    ['too large', 'files', { op: 'read', text: big }, 'invalid_argument', /256 KB/],
    ['a send', 'draft_message', { op: 'send' }, 'invalid_argument', /no such operation/],
    [
      'a send by the other way',
      'tool_call',
      wrapped('draft_message', 'send'),
      'invalid_argument',
      /no such operation/,
    ],
    ['itself', 'tool_call', wrapped('tool_call', 'call'), 'invalid_argument', /called directly/],
    [
      'the search',
      'tool_call',
      wrapped('tool_search', 'search', { query: 'x' }),
      'invalid_argument',
      /called directly/,
    ],
    ['half an envelope', 'tool_call', { op: 'call', name: 'files' }, 'invalid_argument', /required property/],
  ];
  for (const [what, name, args, code, says] of cases) {
    const w = await atWork(x);
    const r = await x.call(w.ctx, name, args);
    assert.equal(r.code, code, what);
    assert.match(textIn(r), says, what);
    const [step] = x.steps(w.run.id);
    assert.equal(step?.status, 'failed', what);
    assert.match(step.tool, /^[\w.:-]+$/);
    await w.end();
  }
  assert.deepEqual(x.policy.judged, []);
  assert.deepEqual([...send.ran, ...files.ran], []);

  const w = await atWork(x);
  await x.call(w.ctx, 'tool_call', wrapped('files', 'read', { n: 2 }), 'id_1');
  const [step] = x.steps(w.run.id);
  assert.deepEqual([step?.tool, step?.operation, step?.status], ['files', 'read', 'done']);
  assert.deepEqual(files.ran[0]?.args, { n: 2 });
  assert.deepEqual((await x.stored(step?.blob ?? '')).callId, 'id_1');
  await w.end();
});

test('executor.effects: every operation is known to the engine, and an allowed effect goes out once, by its authority', async (t) => {
  const mail = fakeTool('mail', {
    read: {},
    label: outside((_, ctx) =>
      words('labelled', { receipt: { level: 'read_back', ref: { key: ctx.key ?? '' }, at: 1 } }),
    ),
    archive: outside(() => {
      throw new EffectNotApplied();
    }),
    own: { ...outside(), engineOnly: true },
  });
  const x = await toolStart(t, [mail]);
  assert.deepEqual(
    ['read', 'label', 'archive', 'own'].map((op) => findSpec('mail', op)?.by),
    ['run', 'run', 'run', undefined],
  );
  assert.equal(findSpec('mail', 'read')?.timeoutMs, 60_000);

  for (const [grantId, by] of [
    [undefined, 'policy'],
    ['grt_1', 'grant:grt_1'],
  ] as const) {
    x.policy.answers.set('mail.label', decision('allow', grantId === undefined ? {} : { grantId }));
    const w = await atWork(x);
    const r = await x.call(w.ctx, 'mail', { op: 'label', text: by });
    assert.equal(textIn(r), 'labelled');
    const a = x.store.readTx((q) => q.prepare('SELECT * FROM actions WHERE run_id = ?').all([w.run.id]));
    assert.equal(a.length, 1);
    assert.deepEqual([a[0]?.['state'], a[0]?.['authorised_by']], ['confirmed', by]);
    assert.equal(mail.ran.at(-1)?.ctx.key, a[0]?.['id']);
    const { approved } = mail.ran.at(-1)?.ctx ?? {};
    assert.deepEqual(JSON.parse(new TextDecoder().decode(approved?.payload)), { text: by });
    assert.deepEqual(approved?.target, JSON.parse(String(a[0]?.['target'])));
    assert.equal((JSON.parse(String(a[0]?.['facts'])) as { effect: string }).effect, 'external_effect');
    assert.match(String(a[0]?.['intent_id']), /^msg:/);
    await w.end();
  }

  x.policy.allow('mail.archive');
  const w = await atWork(x);
  const r = await x.call(w.ctx, 'mail', { op: 'archive' });
  assert.deepEqual([r.code, r.isError], ['tool_failed', true]);
  assert.equal(x.steps(w.run.id)[0]?.status, 'failed');
  await w.end();
});

test('executor.binding: a sign-in that ended while the facts were read refuses the action', async (t) => {
  const mail = fakeTool('mail', { label: outside() });
  const x = await toolStart(t, [mail]);
  x.policy.allow('mail.label');
  mail.facts = () => {
    x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1').run([]));
    return Promise.resolve({
      ...{ subject: null, risks: [], target: { account: x.account }, account: x.account, machine: 'host' },
      payload: new Uint8Array(),
    });
  };
  const w = await atWork(x);
  assert.equal((await x.call(w.ctx, 'mail', { op: 'label' })).code, 'superseded');
  assert.deepEqual(mail.ran, []);
  await w.end();
});

test('executor.schema_table: a fraction or half a character in the arguments is no reason to stop', async (t) => {
  const schema = {
    type: 'object',
    properties: { size: { type: 'number' }, text: { type: 'string' } },
    additionalProperties: false,
  } as const;
  const lamp = fakeTool('lamp', { dim: { schema }, turn: { ...outside(), schema } });
  const x = await toolStart(t, [lamp]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  for (const op of ['dim', 'turn']) {
    const r = await x.call(w.ctx, 'lamp', { op, size: 0.5, text: '\ud83d' });
    assert.match(textIn(r), /did it/, op);
  }
  assert.deepEqual(
    lamp.ran.map((r) => (r.args as { size?: number }).size),
    [0.5, 0.5],
  );
  await w.end();
});

test('executor.withheld: a call whose number went into the vault is refused, and no tool gets half of it', async (t) => {
  const door = fakeTool('door', { open: { effect: 'internal_write' } });
  const x = await toolStart(t, [door]);
  x.policy.allow('door.open');
  const w = await atWork(x);
  const redactor = x.f.host?.port('redactor') ?? assert.fail();
  const pin = { words: '4471829', standIn: '[vault: Shed]', item: 'itm_1' };
  const letsGo = redactor.withhold({ threads: [w.run.threadId], swaps: [pin] });
  const r = await x.call(w.ctx, 'door', { op: 'open', n: 4471829 });
  assert.equal(r.code, 'invalid_argument');
  assert.match(textIn(r), /a part of it is in the vault/);
  assert.equal(door.ran.length, 0);
  assert.equal((await x.call(w.ctx, 'door', { op: 'open', n: 44 })).isError, false);
  // Where a word may stand, the tool gets the stand-in.
  await x.call(w.ctx, 'door', { op: 'open', text: 'with 4471829' });
  assert.deepEqual(
    door.ran.map((c) => c.args),
    [{ n: 44 }, { text: 'with [vault: Shed]' }],
  );
  letsGo();
  await w.end();
});
