import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Labels, Mode } from '@xinu/proto';
import { type Call, mcp, post, send } from '../fakes/fixture-tools.ts';
import { BOTH, PRIVATE, TAINTED } from '../support/policy-start.ts';
import { other, ruleIds, table } from '../support/policy-table.ts';
import { NO_LABELS } from '../support/temp-store.ts';

/**
 * What the app says of a signed permission, held against what the policy decides. The app reads the same file in
 * `PermissionWordsTests`, so a sentence cannot say one thing while the policy does another.
 */
interface Said {
  kind: 'act' | 'send' | 'disclose';
  coversTainted: boolean;
  coversDisclosure: boolean;
  words: string;
  /** What the bot has read when it asks after all. */
  asks: ('outside' | 'private' | 'both')[];
}
const SAID = JSON.parse(
  readFileSync(new URL('../../../proto/fixtures/permission-words.json', import.meta.url), 'utf8'),
) as Said[];
const MODES: readonly Mode[] = ['read_only', 'ask', 'run_everything'];
const EVERYTHING = { mode: 'run_everything' };
const from = (...privateSources: string[]): Labels => ({ ...PRIVATE, privateSources });

test('policy.sentences: each line on a permission says what the policy does, in every mode', async (t) => {
  const { p, judge } = await table(t);
  const acts = mcp(p.server);
  const reads = mcp(p.server, { note: 'x' }, { effect: 'read' });
  const sends: Call = { ...send(post(p.slack)), destination: 'slack:C1', ownRecords: ['record:C1'] };
  const account = { kind: 'account', account: p.server } as const;
  const conversation = { kind: 'conversation', account: p.slack, conversation: 'C1' } as const;
  const signed = {
    act: { tool: acts.tool, operation: 'call', subject: account },
    send: { tool: sends.tool, operation: sends.operation, subject: conversation },
    disclose: { tool: 'mcp:tickets', operation: 'disclose', subject: account },
  };
  let judged = 0;
  assert.equal(SAID.length, 9);
  for (const { kind, coversTainted, coversDisclosure, words, asks } of SAID) {
    const id = p.grant({ ...signed[kind], coversTainted, coversDisclosure });
    const call = { act: acts, send: sends, disclose: reads }[kind];
    for (const mode of MODES)
      for (const attended of [1, 0])
        for (const [what, labels] of [
          ['nothing', NO_LABELS],
          ['outside', TAINTED],
          ['private', PRIVATE],
          ['both', BOTH],
        ] as const) {
          const d = await judge(call, labels, { mode, attended });
          const isAsked = what !== 'nothing' && asks.includes(what);
          // Such a bot only looks things up, whatever was signed for it.
          const isOff = mode === 'read_only' && kind !== 'disclose';
          const row = `${words} ${JSON.stringify({ kind, mode, attended, what })}`;
          assert.equal(d.answer, isOff ? 'block' : isAsked ? 'ask' : 'allow', row);
          judged += 1;
        }
    p.tx((tx) => p.port('grants').revoke(tx, id, 'test'));
  }
  assert.equal(judged, 9 * 3 * 2 * 4);

  // "What else the service does isn't part of this permission."
  const told = p.grant(signed.disclose);
  assert.equal((await judge(acts, PRIVATE)).answer, 'ask');
  p.tx((tx) => p.port('grants').revoke(tx, told, 'test'));
});

test('policy.sentences: "from another conversation or app", and everyday things that it remembers', async (t) => {
  const { p, judge } = await table(t);
  const sends: Call = { ...send(post(p.slack)), destination: 'slack:C1', ownRecords: ['record:C1'] };
  const { tool, operation, subject } = sends;
  assert.ok(subject !== null);
  p.grant({ tool, operation, subject });
  for (const mode of ['ask', 'run_everything']) {
    for (const own of [['slack:C1'], ['record:C1', 'memory:work']])
      assert.equal((await judge(sends, from(...own), { mode })).answer, 'allow', own.join());
    for (const source of ['slack:C2', 'mail:box', 'memory:personal', 'memory:work:sensitive']) {
      const d = await judge(sends, from('slack:C1', source), { mode });
      assert.deepEqual([d.answer, d.covers], ['ask', ['disclosure']], source);
      assert.ok(ruleIds(d).includes('tight.disclosure'));
    }
  }
});

test('policy.private_only: the card offers to cover it, and what tells nobody asks for nothing', async (t) => {
  const { p, judge } = await table(t);
  const acts = mcp(p.server);
  // Without a permission it asks by its mode. "Always" can then cover private information, or it would not hold here.
  const d = await judge(acts, PRIVATE);
  assert.deepEqual([d.answer, d.covers, d.choices.includes('always')], ['ask', ['disclosure'], true]);
  assert.deepEqual((await judge(acts, NO_LABELS)).covers, []);
  // The owner's wider word for the bot stands where no narrower one speaks of this act. It is noted.
  assert.equal((await judge(acts, PRIVATE, EVERYTHING)).answer, 'allow');
  // A read goes on without a permission, and with one that lets the bot tell that server things.
  assert.equal((await judge({ ...acts, effect: 'read' }, PRIVATE)).answer, 'allow');

  // On this Mac it leaves for nobody.
  const app: Call = {
    ...other({ tool: 'computer', operation: 'act', target: { app: 'com.example.notes' } }),
    ...{ subject: { kind: 'app', bundleId: 'com.example.notes', nodeId: 'host' }, canShare: false },
    apps: ['com.example.notes'],
  };
  const { tool, operation, subject } = app;
  assert.ok(subject !== null);
  p.grant({ tool, operation, subject });
  assert.equal((await judge(app, PRIVATE)).answer, 'allow');
});
