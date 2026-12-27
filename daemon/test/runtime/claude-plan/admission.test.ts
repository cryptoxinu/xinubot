import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextPolicy, ModelRef } from '../../../src/models/types.ts';
import {
  admit,
  type AdmitDeps,
  type BillingStatus,
  type TurnFacts,
} from '../../../src/runtime/claude-plan/admission.ts';

const ref: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6', profile: 'plan' };
const policy: ContextPolicy = { spaces: ['home'], dataClass: 'personal', private: false, health: false };

const facts = (over: Partial<TurnFacts> = {}): TurnFacts => ({
  attended: true,
  parentId: null,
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

test('claude-plan.admission: an attended, root, allowed, plan-only turn is admitted', () => {
  assert.deepEqual(admit(facts(), deps()), { ok: true });
});

test('claude-plan.admission: an unattended turn is refused (Xinu rule, not a claim about the terms)', () => {
  const r = admit(facts({ attended: false }), deps());
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.code, 'unattended');
});

test('claude-plan.admission: a child turn is refused', () => {
  const r = admit(facts({ parentId: 'parent-run' }), deps());
  assert.equal(r.ok === false && r.code, 'child');
});

test('claude-plan.admission: a turn for another provider is refused before anything starts', () => {
  const r = admit(facts({ provider: 'openai' }), deps());
  assert.equal(r.ok === false && r.code, 'wrong_provider');
});

test('claude-plan.admission: a space that forbids the provider refuses the turn', () => {
  const r = admit(facts(), deps({ allowed: () => [] }));
  assert.equal(r.ok === false && r.code, 'space_forbids');
});

test('claude-plan.admission: a login that is not certainly plan-only is refused (A7)', () => {
  const r = admit(facts(), deps({}, { planOnly: false }));
  assert.equal(r.ok === false && r.code, 'not_plan_only');
});

test('claude-plan.admission: paid overage being on refuses the turn (A7, no surprise dollars)', () => {
  const r = admit(facts(), deps({}, { overageEnabled: true }));
  assert.equal(r.ok === false && r.code, 'overage_on');
});

test('claude-plan.admission: attendance is checked before billing (the first failing rule wins)', () => {
  const r = admit(facts({ attended: false }), deps({}, { planOnly: false, overageEnabled: true }));
  assert.equal(r.ok === false && r.code, 'unattended');
});
