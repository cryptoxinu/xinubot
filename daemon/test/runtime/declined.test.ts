import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorCode } from '@xinu/proto';
import type { Reader } from '../../src/engine/rows.ts';
import { isExcused } from '../../src/runtime/declined.ts';
import type { StoredCall } from '../../src/tools/stored.ts';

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
