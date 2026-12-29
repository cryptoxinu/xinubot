import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProposedAction } from '../../src/policy/types.ts';
import { changedSince } from '../../src/tools/late-yes.ts';
import { factsOf } from '../support/tool-start.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const AT = 1_800_000_000_000;
const asked = (o: Partial<ProposedAction>): ProposedAction => ({
  ...factsOf({ target: { place: 'here', mark: 'one' }, payload: bytes('At noon\nWith Mira') }),
  ...{ runId: 'run_1', stepId: 'stp_1', tool: 'desk', operation: 'book', effect: 'external_effect' },
  ...o,
});
function changed(now: Partial<ProposedAction>, was: Partial<ProposedAction> = {}): string[] {
  const { target, account, machine, payload, recipients, subject, risks, effect } = asked(was);
  const facts = { subject, risks, effect, ...(recipients === undefined ? {} : { recipients }) };
  const before = { target, machine, facts, createdAt: AT, ...(account === null ? {} : { account }) };
  return changedSince(before, payload, asked(now), { now: AT + 1000, varies: ['mark'] });
}

test('late_yes.same: what is as it was needs no other word, also when a look gives it another number', () => {
  assert.deepEqual(changed({}), []);
  assert.deepEqual(changed({ target: { mark: 'two', place: 'here' } }), []);
  assert.deepEqual(changed({ endsAt: AT + 5000 }), [], 'there is time left');
  assert.deepEqual(changed({ endsAt: AT - 5000 }), [], 'it was over when it was asked, and the card said so');
});

test('late_yes.changed: the card says what is different', () => {
  assert.deepEqual(changed({ payload: bytes('At one\nWith Mira') }), [
    'Before: "At noon".',
    'Now: "At one".',
  ]);
  assert.deepEqual(changed({ endsAt: AT + 500 }), ['The time that it is for has passed.']);
  assert.deepEqual(changed({ recipients: [{ account: 'acc_1', handle: 'kim@firm.example' }] }), [
    'It would reach other people than before.',
  ]);
  assert.deepEqual(changed({ target: { place: 'there' } }), ['What it is about is no longer as it was.']);
  const many = Array.from({ length: 9 }, (_, n) => `Line ${n}`).join('\n');
  assert.equal(changed({ payload: bytes(many) }).length, 5, 'and never so much that nobody reads it');
});
