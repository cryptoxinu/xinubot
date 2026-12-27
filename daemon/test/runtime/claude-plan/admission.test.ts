import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextPolicy, ModelRef } from '../../../src/models/types.ts';
import {
  admit,
  type AdmitDeps,
  type BillingStatus,
  needsLeave,
  type TurnFacts,
} from '../../../src/runtime/claude-plan/admission.ts';

const ref: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6', profile: 'plan' };
const policy: ContextPolicy = { spaces: ['home'], dataClass: 'personal', private: false };

const facts = (over: Partial<TurnFacts> = {}): TurnFacts => ({
  ownersTurn: true,
  provider: 'anthropic',
  refs: [ref],
  policy,
  ...over,
});

const deps = (over: Partial<AdmitDeps> = {}, billing: Partial<BillingStatus> = {}): AdmitDeps => ({
  subscriptionProvider: 'anthropic',
  allowed: (chain) => chain, // allow everything unless a test narrows it
  billing: () => ({ planOnly: true, overageEnabled: false, ...billing }),
  ...over,
});

test('claude-plan.admission: an attended, root, owner turn needs no leave and is admitted', () => {
  assert.deepEqual(admit(facts(), deps()), { ok: true });
});

test('claude-plan.admission: a non-exempt turn with a covering leave is admitted', () => {
  assert.deepEqual(admit(facts({ ownersTurn: false, turn: { ok: true } }), deps()), { ok: true });
});

test('claude-plan.admission: an unattended turn without a leave is refused (no_leave)', () => {
  const r = admit(facts({ ownersTurn: false }), deps());
  assert.equal(r.ok === false && r.code, 'no_leave');
});

test('claude-plan.admission: a child turn without a leave is refused (no_leave)', () => {
  const r = admit(facts({ ownersTurn: false }), deps());
  assert.equal(r.ok === false && r.code, 'no_leave');
});

test('claude-plan.admission: a leave that found the share used refuses the turn', () => {
  const r = admit(facts({ ownersTurn: false, turn: { refused: 'share_used' } }), deps());
  assert.equal(r.ok === false && r.code, 'share_used');
});

test('claude-plan.admission: work that is not the owner’s own is refused (foreign_origin)', () => {
  const r = admit(facts({ ownersTurn: false, turn: { refused: 'foreign_origin' } }), deps());
  assert.equal(r.ok === false && r.code, 'foreign_origin');
});

test('claude-plan.admission: the owner’s attended root turn needs no leave even with an inherited foreign origin', () => {
  // A queued report or result that an owner message turned into their attended root turn is the owner's turn now
  // (`ownersTurn`), though its immutable origin stays foreign. It must pass with no leave (R-637 point 12, finding 12).
  assert.deepEqual(admit(facts({ ownersTurn: true, turn: undefined }), deps()), { ok: true });
});

test('claude-plan.admission: a turn for another provider is refused', () => {
  const r = admit(facts({ provider: 'openai' }), deps());
  assert.equal(r.ok === false && r.code, 'wrong_provider');
});

test('claude-plan.admission: a space that forbids the provider refuses the turn', () => {
  const r = admit(facts(), deps({ allowed: () => [] }));
  assert.equal(r.ok === false && r.code, 'space_forbids');
});

test('claude-plan.admission: a login that is not certainly plan-only is refused', () => {
  const r = admit(facts(), deps({}, { planOnly: false }));
  assert.equal(r.ok === false && r.code, 'not_plan_only');
});

test('claude-plan.admission: paid overage being on refuses the turn (no surprise dollars)', () => {
  const r = admit(facts(), deps({}, { overageEnabled: true }));
  assert.equal(r.ok === false && r.code, 'overage_on');
});

test('claude-plan.admission: the leave gate is checked before billing (the first failing rule wins)', () => {
  const r = admit(facts({ ownersTurn: false }), deps({}, { planOnly: false, overageEnabled: true }));
  assert.equal(r.ok === false && r.code, 'no_leave');
});

test('claude-plan.admission: needsLeave exempts exactly the owner’s own turn', () => {
  assert.equal(needsLeave({ ownersTurn: true }), false);
  assert.equal(needsLeave({ ownersTurn: false }), true);
});
