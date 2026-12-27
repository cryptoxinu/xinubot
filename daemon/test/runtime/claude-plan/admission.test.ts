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
  attended: true,
  parentId: null,
  origin: 'owner',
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
  assert.deepEqual(admit(facts({ attended: false, turn: { ok: true } }), deps()), { ok: true });
});

test('claude-plan.admission: an unattended turn without a leave is refused (no_leave)', () => {
  const r = admit(facts({ attended: false }), deps());
  assert.equal(r.ok === false && r.code, 'no_leave');
});

test('claude-plan.admission: a child turn without a leave is refused (no_leave)', () => {
  const r = admit(facts({ parentId: 'parent-run' }), deps());
  assert.equal(r.ok === false && r.code, 'no_leave');
});

test('claude-plan.admission: a leave that found the share used refuses the turn', () => {
  const r = admit(facts({ attended: false, turn: { refused: 'share_used' } }), deps());
  assert.equal(r.ok === false && r.code, 'share_used');
});

test('claude-plan.admission: work that is not the owner’s own is refused (foreign_origin)', () => {
  const r = admit(
    facts({ attended: false, origin: 'job_fired', turn: { refused: 'foreign_origin' } }),
    deps(),
  );
  assert.equal(r.ok === false && r.code, 'foreign_origin');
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
  const r = admit(facts({ attended: false }), deps({}, { planOnly: false, overageEnabled: true }));
  assert.equal(r.ok === false && r.code, 'no_leave');
});

test('claude-plan.admission: needsLeave exempts only an attended root owner turn', () => {
  assert.equal(needsLeave({ attended: true, parentId: null, origin: 'owner' }), false);
  assert.equal(needsLeave({ attended: false, parentId: null, origin: 'owner' }), true);
  assert.equal(needsLeave({ attended: true, parentId: 'p', origin: 'owner' }), true);
  assert.equal(needsLeave({ attended: true, parentId: null, origin: 'other' }), true);
});
