import type { Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import {
  type Claim,
  type ClaimState,
  type MetricClaims,
  claimsOf,
  figuresFor,
  givenBy,
  newFigures,
} from './claims.ts';
import { type StoredDrafts, flagged } from './drafts.ts';
import { ownerWords } from './relations.ts';
import type { Draft } from './types.ts';

export interface FigureParts {
  drafts: StoredDrafts;
  metricClaims: () => MetricClaims | null;
}

/** The figures of a text that the owner gave themselves: what was not in that of the model they have put there. */
export function givenIn(r: Reader, drafts: StoredDrafts, d: Draft, text: string): string[] {
  const owner = [ownerWords(r, d.runId), ...newFigures(text, d.context.modelText)];
  return givenBy({ space: d.space, ask: d.context.ask, owner, untrusted: drafts.labelsOf(r, d).untrusted });
}
const isClaim = (c: Json): c is JsonObject & Claim =>
  typeof c === 'object' && c !== null && !Array.isArray(c) && typeof c['recordId'] === 'string';
const noteOf = (d: Draft): string => d.context.notes.find((n) => n.flag === 'claim_open')?.text ?? '';
const linesOf = (s: ClaimState): string => s.open.join('. ');

/** A draft against the figures of this moment. Those that it was written with have to be the approved ones still. */
function judged(r: Reader, o: FigureParts, d: Draft): ClaimState {
  const { drafts, metricClaims } = o;
  const text = drafts.textOf(r, d);
  const { missing, ask } = d.context;
  const { space } = d;
  const q = { space, text, missing, given: givenIn(r, drafts, d, text) };
  const had = d.claims.filter(isClaim);
  const now = claimsOf(metricClaims(), { ...q, figures: had });
  if (now.open.length > 0) return now;
  return claimsOf(metricClaims(), {
    ...q,
    figures: figuresFor(metricClaims(), space, [ask.brief, ...ask.points, text]),
  });
}
/** What is open and was not said on the card, so nobody has seen it. */
const unseen = (d: Draft, s: ClaimState): string[] => s.open.filter((line) => !noteOf(d).includes(line));

/**
 * After a figure was changed, approved or deleted: each draft that can still go out says what is open now. A send that
 * waits is taken back when more is open than its card said to whoever approved it (rule 31).
 */
export function figuresAgain(t: Tx, o: FigureParts): void {
  for (const seen of o.drafts.alive(t)) {
    const s = judged(t, o, seen);
    const isOpen = seen.context.flags.includes('claim_open');
    const isNew = unseen(seen, s).length > 0;
    if (!isNew && isOpen === s.open.length > 0) continue;
    const d = isNew && seen.actionId !== null ? o.drafts.changes(t, seen, 'edit') : seen;
    const context = flagged(d.context, 'claim_open', s.open.length > 0, linesOf(s));
    o.drafts.save(t, { ...d, context, claims: s.open.length > 0 ? d.claims : s.claims });
  }
}

/** Whether a draft may leave as its card stands: nothing is open that the card did not say. */
export const isAsSaid = (r: Reader, o: FigureParts, d: Draft): boolean =>
  unseen(d, judged(r, o, d)).length === 0;
