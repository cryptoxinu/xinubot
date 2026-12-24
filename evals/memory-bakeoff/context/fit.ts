/**
 * What code does before each request so that it fits, whatever the model: a plan made of plain steps. The worker carries
 * the steps out in this order and asks again; `play` in `run-faults-context.ts` shows it on the awkward cases.
 */
import type { ModelFacts } from './models.ts';
import { limits, type Limits, type Seen } from './rule.ts';

export interface Part {
  id: string;
  kind: 'prefix' | 'log' | 'words' | 'turn' | 'result' | 'picture' | 'input';
  /** Estimated tokens. */
  tokens: number;
  /** Belongs to the run in progress. */
  live: boolean;
}
export type Step =
  | { do: 'cut_result'; id: string; to: number }
  | { do: 'drop_picture'; id: string }
  | { do: 'compact' }
  | { do: 'shrink_live'; ids: string[] }
  | { do: 'send' }
  | { do: 'other_model'; why: 'too_small' | 'input_too_long' };
/** A picture that is gone leaves one line with its reference. */
export const STUB = 40;
/** A result that was cut leaves its beginning, its end and how to read the rest. */
const LEAST = 500;

export function plan(
  parts: readonly Part[],
  m: ModelFacts,
  writer: ModelFacts,
  seen: Seen,
  where: 'between' | 'within',
  compacted = false,
): Step {
  const l: Limits = limits(m, writer, seen);
  if (!l.talks) return { do: 'other_model', why: 'too_small' };
  const total = parts.reduce((a, p) => a + p.tokens, 0);
  const input = parts.filter((p) => p.kind === 'input').reduce((a, p) => a + p.tokens, 0);
  const prefix = parts.filter((p) => p.kind === 'prefix').reduce((a, p) => a + p.tokens, 0);
  // Nobody shortens the owner's own words. What does not fit this model goes to one that takes it.
  if (prefix + input > l.hard) return { do: 'other_model', why: 'input_too_long' };
  const big = parts.find((p) => p.kind === 'result' && p.tokens > Math.max(LEAST, l.oneResult));
  if (big !== undefined) return { do: 'cut_result', id: big.id, to: Math.max(LEAST, l.oneResult) };
  const pictures = parts.filter((p) => p.kind === 'picture' && p.tokens > STUB);
  if (pictures.length > 1 && pictures.reduce((a, p) => a + p.tokens, 0) > l.pictures)
    return { do: 'drop_picture', id: (pictures[0] as Part).id };
  if (total <= (where === 'between' ? l.between : l.within)) return { do: 'send' };
  if (!compacted && parts.some((p) => !p.live && !['prefix', 'log', 'words'].includes(p.kind)))
    return { do: 'compact' };
  // All that is left belongs to the run in progress: its older results go down to their beginning and end.
  const old = parts.filter((p) => p.live && p.kind === 'result' && p.tokens > LEAST).slice(0, -1);
  if (old.length > 0) return { do: 'shrink_live', ids: old.map((p) => p.id) };
  return { do: 'send' };
}

export interface Tried {
  sent: boolean;
  steps: string[];
  requests: number;
  /** Estimated tokens of the request that went through. */
  size: number;
}
/** Carries the plan out against a pretend provider that counts `real` tokens for one estimated and refuses above what it `takes`. */
export function carryOut(
  start: readonly Part[],
  m: ModelFacts,
  writer: ModelFacts,
  real: number,
  first: Seen = {},
  takes = Math.min(m.window, (m.maxInput ?? Infinity) + 8_000),
): Tried {
  let parts = [...start];
  let seen = first;
  let compacted = false;
  const steps: string[] = [];
  let requests = 0;
  for (let k = 0; k < 200; k++) {
    const s = plan(
      parts,
      m,
      writer,
      seen,
      parts.some((p) => p.live && p.kind !== 'input') ? 'within' : 'between',
      compacted,
    );
    if (steps.at(-1) !== s.do) steps.push(s.do);
    if (s.do === 'other_model') return { sent: false, steps, requests, size: 0 };
    if (s.do === 'cut_result') parts = parts.map((p) => (p.id === s.id ? { ...p, tokens: s.to } : p));
    if (s.do === 'drop_picture') parts = parts.map((p) => (p.id === s.id ? { ...p, tokens: STUB } : p));
    if (s.do === 'shrink_live')
      parts = parts.map((p) => (s.ids.includes(p.id) ? { ...p, tokens: LEAST } : p));
    if (s.do === 'compact') {
      const l = limits(m, writer, seen);
      parts = [
        ...parts.filter((p) => p.kind === 'prefix'),
        { id: 'log', kind: 'log', tokens: l.start.log, live: false },
        { id: 'words', kind: 'words', tokens: l.start.words + l.start.tail, live: false },
        ...parts.filter((p) => p.live),
      ];
      compacted = true;
    }
    if (s.do === 'send') {
      requests++;
      const size = parts.reduce((a, p) => a + p.tokens, 0);
      if (size * real + 8_000 <= takes) return { sent: true, steps, requests, size };
      // Refused: what was sent, in estimated tokens, is now known not to fit. Every refusal takes at least a tenth off.
      steps.push('refused');
      if (requests >= 4) return { sent: false, steps, requests, size };
      seen = { ...seen, refusedAt: Math.min(seen.refusedAt ?? Infinity, size) * 0.75 };
      compacted = false;
    }
  }
  return { sent: false, steps, requests, size: 0 };
}
