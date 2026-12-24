import type { Json } from '@xinu/proto';
import { wordsOf, plain } from './normalise.ts';

/** An approved figure, as a tracker holds it (L24). */
export interface Claim {
  recordId: string;
  rev: number;
  metric: string;
  period: string;
  value: number | string;
  unit: string;
  asOf: string;
}
export interface MetricClaims {
  /** What a draft may state. */
  approved(space: string, metrics?: string[]): Claim[];
  check(
    space: string,
    text: string,
    claims: Claim[],
  ): { open: { text: string; why: 'differs' | 'no_row' | 'changed' }[] };
}
declare module '../host.ts' {
  interface PortMap {
    /** L24. Without it no figure is known to be approved. */
    metricClaims: MetricClaims;
  }
}

/** An amount of money, a share, or a count with a word of size. */
const FIGURE =
  /(?:[$€£¥₹]\s?\d[\d.,]*(?:\s?(?:k|m|mn|bn|b|thousand|million|billion))?\b)|\b\d[\d.,]*\s?(?:%|percent\b|per cent\b|[$€£]|(?:dollars?|euros?|pounds?|francs?|usd|eur|gbp|chf)\b|(?:k|mn?|bn|thousand|million|billion)\b)/giu;

/** The approved figures whose metric is named in what the draft is made of. */
export function figuresFor(port: MetricClaims | null, space: string, texts: readonly string[]): Claim[] {
  if (port === null) return [];
  const said = ` ${wordsOf(plain(texts.join(' '))).join(' ')} `;
  return port
    .approved(space)
    .filter((c) => said.includes(` ${wordsOf(plain(c.metric.replaceAll('_', ' '))).join(' ')} `));
}

export interface ClaimState {
  /** For `drafts.claims`: the approved figures in the text, and what is still missing. */
  claims: Json[];
  /** A line for each that is open. Empty: nothing keeps a grant from sending it. */
  open: string[];
}
const WHY = {
  differs: 'is not the approved figure',
  no_row: 'has no approved figure behind it',
  changed: 'has changed since it was approved',
};
export function claimsOf(
  port: MetricClaims | null,
  q: { space: string; text: string; figures: readonly Claim[]; missing: readonly string[] },
): ClaimState {
  const missing = q.missing.map((m) => ({ missing: m }));
  const left = q.missing.map((m) => `Not known: ${m}`);
  if (port === null) {
    const found = [...new Set([...q.text.matchAll(FIGURE)].map((m) => m[0].trim()))];
    return { claims: missing, open: [...left, ...found.map((f) => `Nobody has approved the figure ${f}`)] };
  }
  const said = plain(q.text);
  const kept = q.figures.filter((c) => said.includes(plain(String(c.value))));
  const { open } = port.check(q.space, q.text, kept);
  return {
    claims: [...kept.map((c) => ({ ...c })), ...missing],
    open: [
      ...left,
      ...open.map((o) => {
        const row =
          q.figures.find((c) => o.text.includes(c.metric)) ??
          (q.figures.length === 1 ? q.figures[0] : undefined);
        const approved =
          row === undefined ? '' : `. Approved: ${row.metric} ${row.value} ${row.unit}, as of ${row.asOf}`;
        return `${o.text} ${WHY[o.why]}${approved}`;
      }),
    ],
  };
}
