import type { ErrorCode, JsonObject } from '@xinu/proto';
import type { Budget } from '../engine/types.ts';
import type { AllowedChain, ContextPolicy, ModelClient, ModelRef } from '../models/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import { BudgetGate } from '../runtime/budget-gate.ts';
import { checked } from '../runtime/provider-check.ts';
import { revisionOf, schemaOf } from './prompt.ts';
import type { LintFailure } from './types.ts';

const MOST_MS = 60_000;
/** With less time than this no model answers, and asking costs money. */
const LEAST_MS = 5_000;
/** Tokens beside the message itself: the form around it, and what some models think before they write. */
const ROOM = 700;
const TOKENS_A_WORD = 1.6;
/** Of a text that can be anything, as links and other scripts have no words to count. */
const BYTES_A_TOKEN = 2;

export interface WriterParts {
  clock: Clock;
  redactor: () => Redactor;
  client: () => ModelClient;
  allowed: () => AllowedChain;
  budget: () => Pick<Budget, 'reserve' | 'settle' | 'ratio'>;
}
export interface WriteAsk {
  runId: string;
  /** Names the requests in what they cost. */
  key: string;
  chain: ModelRef[];
  policy: ContextPolicy;
  prefix: string;
  request: string;
  /** The first text and what is wrong with it, for the one revision. */
  revise?: { draft: string; failures: readonly LintFailure[]; again?: true };
  /** By the clock's `elapsed`: when it is of no use any more. */
  until?: number;
  withSubject: boolean;
  /** The words that are wanted. */
  length: number;
  /** What must stand in it word for word. */
  kept: string;
}
export interface Written {
  text: string;
  subject?: string;
  missing: string[];
  model: ModelRef;
}
export type Outcome =
  | ({ ok: true } & Written)
  /** `twice`: it has been asked for once more already. */
  | { ok: false; code: ErrorCode; why: string; twice?: true };

/** The one call that writes: without tools, without memory and without anything a bot said before. */
export async function write(p: WriterParts, q: WriteAsk, signal: AbortSignal): Promise<Outcome> {
  const { chain, refusal } = checked(p.allowed(), q.chain, q.policy);
  if (refusal !== null) return { ok: false, code: 'policy_blocked', why: refusal };
  const gate = new BudgetGate(p.budget());
  const clean = (text: string): string => p.redactor().redact(text, 'provider').text;
  const user = [
    q.request,
    ...(q.revise === undefined ? [] : [revisionOf(q.revise.draft, q.revise.failures)]),
  ];
  const key = `${q.key}${q.revise === undefined ? '' : q.revise.again === true ? ':fix2' : ':fix'}`;
  // An answer that has not the form is asked for once more, and no third time.
  for (const attempt of ['', ':again']) {
    const left = Math.min(MOST_MS, (q.until ?? Infinity) - p.clock.elapsed());
    if (left < LEAST_MS) return { ok: false, code: 'timeout', why: 'there was no time left for it' };
    gate.step = { runId: q.runId, stepId: `${key}${attempt}` };
    const stop = new AbortController();
    const timer = p.clock.setTimer(left, () => stop.abort());
    let said = '';
    let model = chain[0];
    try {
      const answer = p.client().stream(
        {
          ...{ chain, policy: q.policy, tools: [], cacheTtl: 'short', attempts: gate },
          maxOutputTokens:
            Math.ceil(q.length * 2 * TOKENS_A_WORD + Buffer.byteLength(q.kept) / BYTES_A_TOKEN) + ROOM,
          system: [{ text: clean(q.prefix), cacheMark: true }],
          messages: [{ role: 'user', content: [{ type: 'text', text: clean(user.join('\n')) }] }],
          output: schemaOf(q.withSubject),
        },
        AbortSignal.any([signal, stop.signal]),
      );
      for await (const e of answer) {
        if (e.type === 'text') said += e.text;
        else if (e.type === 'error') return { ok: false, code: e.code, why: e.detail };
        else if (e.type === 'stop') {
          model = e.ref;
          if (e.reason === 'refused')
            return { ok: false, code: 'tool_failed', why: 'the model refused to write this' };
        }
      }
    } catch (e) {
      if (!stop.signal.aborted || signal.aborted) throw e;
    } finally {
      timer.cancel();
    }
    // A request that is cut off ends without a word.
    signal.throwIfAborted();
    if (stop.signal.aborted) return { ok: false, code: 'timeout', why: 'the model did not answer in time' };
    const found = readAnswer(said, q.withSubject);
    if (found !== null && model !== undefined) return { ok: true, ...found, model };
  }
  const why = 'the model did not answer in the form that was asked for';
  return { ok: false, code: 'tool_failed', why, twice: true };
}

/** What a model answered is data of an unknown maker: it has the form, or it is none. */
export function readAnswer(said: string, withSubject: boolean): Omit<Written, 'model'> | null {
  let value: unknown;
  try {
    value = JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { text, subject, missing } = value as JsonObject;
  if (typeof text !== 'string' || text.trim() === '') return null;
  if (withSubject && (typeof subject !== 'string' || subject.trim() === '')) return null;
  return {
    text,
    ...(withSubject && typeof subject === 'string' ? { subject } : {}),
    missing: Array.isArray(missing)
      ? missing.filter((m): m is string => typeof m === 'string' && m.trim() !== '').slice(0, 12)
      : [],
  };
}
