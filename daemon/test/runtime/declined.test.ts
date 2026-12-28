import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { ErrorCode } from '@xinu/proto';
import type { Reader } from '../../src/engine/rows.ts';
import type { ModelRequest } from '../../src/models/types.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { isExcused, judge } from '../../src/runtime/declined.ts';
import type { StoredCall } from '../../src/tools/stored.ts';
import { FakeClock } from '../support/fake-clock.ts';

/** A run in which nothing waits for the owner's word. */
const nothingWaits = { prepare: () => ({ get: () => undefined }) } as unknown as Reader;
const after = (code: ErrorCode) => [
  { stepId: 'step', stored: { call: { name: 'page' }, result: { code } } as unknown as StoredCall },
];

test('told.rules: whatever the policy refuses with is a rule and no refusal of the model', () => {
  const codes: ErrorCode[] = [
    ...(['policy_blocked', 'use_search', 'provider_not_allowed'] as const),
    ...(['duplicate_unresolved', 'paused', 'approval_expired'] as const),
  ];
  for (const code of codes) assert.equal(isExcused(nothingWaits, 'run', after(code)), true, code);
  // A tool that broke says nothing of what the model did next.
  assert.equal(isExcused(nothingWaits, 'run', after('tool_failed')), false);
});

test('told.rules: a step that waits for a yes, or was refused since the last word of the owner, is the reason', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => {
    db.close();
  });
  db.exec('CREATE TABLE actions (run_id TEXT, step_id TEXT, state TEXT)');
  const r = {
    prepare: (sql: string) => ({ get: (p: string[]) => db.prepare(sql).get(...p) }),
  } as unknown as Reader;
  const calls = after('tool_failed');
  const isReason = (state: string, stepId: string, runId = 'run'): boolean => {
    db.exec('DELETE FROM actions');
    db.prepare('INSERT INTO actions VALUES (?, ?, ?)').run(runId, stepId, state);
    return isExcused(r, 'run', calls);
  };
  for (const state of ['proposed', 'refused', 'expired']) assert.ok(isReason(state, 'step'), state);
  assert.ok(isReason('proposed', 'before'), 'it waits still, whenever it was asked');
  assert.ok(!isReason('refused', 'before'), 'that was for an order before');
  assert.ok(!isReason('confirmed', 'step') && !isReason('proposed', 'step', 'another'));
});

test('told.reads: the judge gets the words of its conversation as the vault left them', async () => {
  const redactor = new PatternRedactor();
  redactor.withhold({
    threads: ['thr_a'],
    swaps: [{ words: 'summer', standIn: '[vault: Know]', item: 'itm_1' }],
  });
  const sent: ModelRequest[] = [];
  await judge(
    {
      ...{ clock: new FakeClock(), redactor: () => redactor },
      client: () => ({
        catalogue: () => Promise.resolve([]),
        async *stream(req) {
          sent.push(req);
          yield await Promise.resolve({ type: 'text', index: 0, text: '{}', done: true } as const);
        },
      }),
    },
    {
      ...{ runId: 'run', threadId: 'thr_a', stepId: 'step', signal: new AbortController().signal },
      budget: { reserve: () => assert.fail(), settle: () => undefined, ratio: () => null },
      chain: [{ provider: 'fake', model: 'judge' }],
      policy: { spaces: ['personal'], dataClass: 'personal', private: false, health: false },
      wanted: { before: 'They know me as summer.', order: 'Sign me in with summer.' },
      answer: 'I can not sign in with summer.',
    },
  );
  const [req] = sent;
  assert.equal(req?.threadId, 'thr_a', 'what sends it looks once more');
  const said = JSON.stringify(req.messages);
  assert.ok(said.includes('[vault: Know]') && !said.includes('summer'), said);
});
