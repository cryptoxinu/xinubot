import type { Offer } from '../compare/offer.ts';
import type { CellAt, RowAt } from '../lookup/page.ts';
import type { Part, Way } from '../lookup/planned.ts';
import { type LearnedStep, areSteps, inputName, inputOf } from './types.ts';

/** A control as a page names it. Its place on the screen and its id are of one page and are never kept. */
export interface Control {
  role: string;
  name: string;
}
/** What a run did at one place, as its calls said it and code carried it out. No value and no text of a page is in it. */
export type Trace =
  /** Where the way begins, when that is not the front of the site. */
  | { did: 'open'; path: string }
  | {
      did: 'search';
      fill: { at: Control; isChoice: boolean; input: string; part?: Part; as?: Way }[];
      press: Control;
    }
  | { did: 'read'; kind: string; row: RowAt; cells: Record<string, CellAt> };
type Search = Extract<Trace, { did: 'search' }>;

const key = (c: Control): string => JSON.stringify([c.role, c.name]);
/** A search that was made again in full before anything was read led nowhere: "Please fill in: from". */
const isWithin = (a: Search, b: Search): boolean =>
  key(a.press) === key(b.press) && a.fill.every((f) => b.fill.some((g) => key(f.at) === key(g.at)));
const withoutTries = (all: readonly Trace[]): Trace[] =>
  all.filter((x, i) => {
    if (x.did !== 'search') return true;
    const next = all.slice(i + 1);
    const end = next.findIndex((y) => y.did === 'read');
    return !next.slice(0, end < 0 ? undefined : end).some((y) => y.did === 'search' && isWithin(x, y));
  });

/**
 * The way that a run went, as steps for code (rule 83). Null: nothing was searched, or something of it is no step that
 * code may take again.
 */
export function stepsOf(all: readonly Trace[]): LearnedStep[] | null {
  const reads = all.filter((x) => x.did === 'read');
  if (all.at(-1)?.did !== 'read' || !all.some((x) => x.did === 'search')) return null;
  // Two pages of one kind are the way from one to the next, which no call of the lookup has made.
  if (new Set(reads.map((x) => x.kind)).size < reads.length) return null;
  const steps = written(all);
  return steps !== null && areSteps(steps) ? steps : null;
}
/** The way to the results of a search, as the owner has shown it. */
export function shownSteps(all: readonly Trace[]): LearnedStep[] | null {
  const steps = written(all);
  return steps !== null && areSteps(steps, { shown: true }) ? steps : null;
}
/** What code has done when it went a way that was shown, so that the whole way can be learned from there. */
export function traceOf(steps: readonly LearnedStep[]): Trace[] {
  const [first] = steps;
  const out: Trace[] = first?.do === 'open' && first.path !== '/' ? [{ did: 'open', path: first.path }] : [];
  const found = new Map<string, Control>();
  let fill: Search['fill'] = [];
  for (const s of steps) {
    if (s.do === 'find') found.set(s.ref, { role: s.role, name: s.label });
    const at = 'ref' in s ? found.get(s.ref) : undefined;
    if (at === undefined) continue;
    if (s.do === 'type' || s.do === 'choose') {
      const of = inputOf(s.input);
      if (of !== null) fill.push({ at, isChoice: s.do === 'choose', ...of });
    } else if (s.do === 'press_search') {
      out.push({ did: 'search', fill, press: at });
      fill = [];
    }
  }
  return out;
}

/** Null: a control has no name, or takes what is no input. */
function written(all: readonly Trace[]): LearnedStep[] | null {
  const steps: LearnedStep[] = [{ do: 'open', path: all.find((x) => x.did === 'open')?.path ?? '/' }];
  let n = 0;
  /** What has no name is not found again on another day. */
  let isNamed = true;
  const find = ({ role, name }: Control): string => {
    isNamed &&= name !== '';
    n += 1;
    steps.push({ do: 'find', ref: `c${n}`, role, label: name });
    return `c${n}`;
  };
  for (const x of withoutTries(all)) {
    if (x.did === 'open') continue;
    if (x.did === 'read') {
      const { kind, row, cells } = x;
      steps.push({
        ...{ do: 'read', into: kind, rowRole: row.role, cells },
        ...(row.has === undefined || row.has === '' ? {} : { rowHas: row.has }),
      });
      continue;
    }
    for (const { at, isChoice, ...of } of x.fill) {
      const input = inputName(of);
      if (inputOf(input) === null) return null;
      steps.push({ do: isChoice ? 'choose' : 'type', ref: find(at), input });
    }
    steps.push({ do: 'press_search', ref: find(x.press) });
  }
  return isNamed ? steps : null;
}

const fieldsOf = (o: Pick<Offer, 'fields'>): string =>
  JSON.stringify(Object.entries(o.fields).sort(([a], [b]) => (a < b ? -1 : 1)));
/** Whether code has read what the model did: as many rows of each kind, and each of them the same in every field. */
export function areSame(
  a: readonly Pick<Offer, 'kind' | 'fields'>[],
  b: readonly Pick<Offer, 'kind' | 'fields'>[],
): boolean {
  const of = (all: typeof a): string[] => all.map((o) => `${o.kind.toLowerCase()} ${fieldsOf(o)}`).sort();
  return JSON.stringify(of(a)) === JSON.stringify(of(b));
}
export const isSameWay = (a: readonly LearnedStep[], b: readonly LearnedStep[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
