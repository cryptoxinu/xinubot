import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closedWay } from '../../src/policy/closed-way.ts';
import type { Decision } from '../../src/policy/types.ts';

// "Can't" becomes "how" (R-699, point 2): of whatever is closed the model hears who opens it.

const blockedBy = (...ids: string[]): Pick<Decision, 'answer' | 'rules'> => ({
  answer: 'block',
  rules: ids.map((ruleId) => ({ ruleId })) as Decision['rules'],
});

test('closed_way.each: every rule that blocks says who opens it, or what is left, and no reason of its own', () => {
  const says: Record<string, RegExp> = {
    'setting.local_only': /no web search.* in the app under Rules/,
    'setting.block': /"never happens".* in the app under Rules/,
    'mode.read_only': /only look things up.* in the app under "What it may do"/,
    'account.paused': /paused this account.* in the app under Connections/,
    bot_permission: /owner can give it to you/,
    automation_tools: /owner can add it there/,
    parent_tools: /Say so in the result/,
    clock: /until the owner is there/,
    silence_limit: /until they are/,
    'hard.purchase': /theirs to do/,
    'hard.sign': /theirs to do/,
    'hard.password_change': /theirs to do/,
    'hard.something_new': /theirs to do/,
    'hard.facts': /Say so/,
    'hard.error': /once more later/,
    'denial.dnl_1': /take it back under Rules/,
  };
  for (const [id, way] of Object.entries(says)) {
    const text = closedWay(blockedBy(id)) ?? assert.fail(id);
    assert.match(text, way);
    assert.ok(text.endsWith(`(${id})`), text);
    assert.doesNotMatch(text, /not allowed|unsafe|should not|danger/i);
  }
});

test('closed_way.final: what the owner has switched off, set to read only or paused is tried in no other way', () => {
  for (const id of ['setting.local_only', 'setting.block', 'mode.read_only', 'account.paused'])
    assert.match(closedWay(blockedBy(id)) ?? '', /That is final, so do not try it another way/, id);
  // What another bot may do, or what only breaks off for now, is no last word of the owner.
  for (const id of ['bot_permission', 'hard.error'])
    assert.doesNotMatch(closedWay(blockedBy(id)) ?? '', /final/, id);
});

test('closed_way.last: the rule that decided speaks, and what asks has a card instead', () => {
  assert.match(closedWay(blockedBy('mode.read_only', 'hard.sign')) ?? '', /only the owner signs/);
  assert.equal(closedWay({ ...blockedBy('setting.block'), answer: 'ask' }), null);
  assert.equal(closedWay(blockedBy()), null);
});
