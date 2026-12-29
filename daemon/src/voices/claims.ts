import type { Json } from '@xinu/proto';
import { wordsOf, plain } from './normalise.ts';

/** The tracker that holds the figures of the owner's company. */
export const FIGURES = 'company-metrics';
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
  /** What a draft may state. What cannot be read is not approved. */
  approved(space: string, metrics?: string[]): Claim[];
  check(
    space: string,
    text: string,
    claims: Claim[],
    missing?: readonly string[],
  ): {
    open: { text: string; why: 'differs' | 'no_row' | 'changed' }[];
    /** The figures of which nothing is approved, each by its one name. */
    needs?: string[];
    /** The approved figures that the text gives, for whoever knows them better than by their digits. */
    stated?: Claim[];
  };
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

/** Of a figure without a name: the space has no tracker of them, or none for this one. */
export const THIS_DRAFT = 'this draft';
export interface ClaimState {
  /** The figures of which nothing is approved, as the owner is asked for them. */
  needs: string[];
  /** For `drafts.claims`: the approved figures in the text, and what is still missing. */
  claims: Json[];
  /** A line for each that is open. Empty: nothing keeps a grant from sending it. */
  open: string[];
  /** The figures that are open, each as it stands in the text. */
  figures: string[];
}
const WHY = {
  differs: 'is not the approved figure',
  no_row: 'has no approved figure behind it',
  changed: 'has changed since it was approved',
};
/** The number and its size. How the money is written makes no other figure of it: "$20" is "20 dollars". */
const sizeOf = (figure: string): string => {
  const f = figure.toLowerCase();
  const size =
    /(?<=\d\s?)(?:k|thousand|mn?|million|bn?|billion|%|percent|per cent)(?![a-z])/.exec(f)?.[0] ?? '';
  const [one = ''] = size === 'percent' || size === 'per cent' ? '%' : size;
  return `${/\d[\d.,]*\d|\d/.exec(f)?.[0] ?? ''}${one}`;
};
/** The amounts, shares and counts with a word of size in a text, each as it stands there. */
export const moneyIn = (text: string): string[] => [...text.matchAll(FIGURE)].map((m) => m[0].trim());

/** The figures of a text that another one has not. */
export function newFigures(text: string, before: string): string[] {
  const had = new Set(moneyIn(before).map(sizeOf));
  return moneyIn(text).filter((f) => !had.has(sizeOf(f)));
}
/** What the owner gave for one draft: they need nobody's yes for a figure of their own in Personal. */
export const givenBy = (q: {
  space: string;
  ask: { brief: string; points: readonly string[]; verbatim: readonly string[] };
  /** What they wrote themselves, anywhere in the talk or into the text. It counts whatever else was read there. */
  owner: readonly string[];
  /** Something from outside was in reach, so the brief of the bot can hold the figure of a stranger. */
  untrusted: boolean;
}): string[] =>
  q.space !== 'personal'
    ? []
    : [...q.owner, ...(q.untrusted ? [] : [q.ask.brief, ...q.ask.points, ...q.ask.verbatim])];

/** Whether every amount in this is in one of those texts, however it is written there. */
export function isIn(texts: readonly string[], figure: string): boolean {
  const had = new Set(texts.flatMap(moneyIn).map(sizeOf));
  const all = moneyIn(figure);
  return all.length > 0 && all.every((f) => had.has(sizeOf(f)));
}

export function claimsOf(
  port: MetricClaims | null,
  q: {
    space: string;
    text: string;
    figures: readonly Claim[];
    missing: readonly string[];
    /** Texts whose figures need nobody's yes. */
    given: readonly string[];
  },
): ClaimState {
  const missing = q.missing.map((m) => ({ missing: m }));
  const left = q.missing.map((m) => `Not known: ${m}`);
  if (port === null) {
    const found = [...new Set(moneyIn(q.text))].filter((f) => !isIn(q.given, f));
    return {
      needs: [],
      claims: missing,
      figures: found,
      open: [...left, ...found.map((f) => `Nobody has approved the figure ${f}`)],
    };
  }
  const said = plain(q.text);
  const kept = q.figures.filter((c) => said.includes(plain(String(c.value))));
  const approved = port.approved(q.space).toSorted((a, b) => (a.asOf < b.asOf ? 1 : -1));
  const { open: all, stated = kept, needs: named = [] } = port.check(q.space, q.text, kept, q.missing);
  const open = all.filter((o) => o.why !== 'no_row' || !isIn(q.given, o.text));
  // A first figure may arrive before the space has a tracker or a name for it.
  const isNameless = named.length === 0 && q.space === 'work' && all.some((o) => o.why === 'no_row');
  return {
    needs: isNameless ? [THIS_DRAFT] : named,
    claims: [...stated.map((c) => ({ ...c })), ...missing],
    figures: open.map((o) => o.text),
    open: [
      ...left,
      ...open.map((o) => {
        // What is approved now, and not what was when the text was written.
        const only = q.figures.length === 1 ? q.figures[0]?.recordId : undefined;
        const row =
          approved.find((c) => o.text.includes(c.metric)) ?? approved.find((c) => c.recordId === only);
        const instead =
          row === undefined ? '' : `. Approved: ${row.metric} ${row.value} ${row.unit}, as of ${row.asOf}`;
        return `${o.text} ${WHY[o.why]}${instead}`;
      }),
    ],
  };
}
