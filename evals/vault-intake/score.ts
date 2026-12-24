import type { Case } from './corpus.ts';
import { type Span, onlyAsCode, recognise, suspect } from './recognise.ts';

export interface Reading {
  spans: readonly Pick<Span, 'start' | 'end'>[];
  /** Nothing was taken, and a second reader is asked. */
  asked: boolean;
}
export type Reader = (text: string) => Reading;

export interface Score {
  messages: number;
  secrets: number;
  missed: number;
  /** Missed, in a message that the second reader gets. */
  missedButAsked: number;
  /** Found only by the rule for sign-in codes, which drops a value. */
  dropped: number;
  clean: number;
  falseCatches: number;
  /** Clean messages that the second reader gets. */
  cleanAsked: number;
  /** Parts taken out of a message with a secret that belong to none. */
  extra: number;
  missedCases: string[];
  falseCases: string[];
}

/** Where each secret of a case stands, in order. */
function places(c: Case): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let from = 0;
  for (const secret of c.cut) {
    const at = c.text.indexOf(secret, from);
    if (at < 0) throw new Error(`${c.id}: a secret is not in its text`);
    out.push({ start: at, end: at + secret.length });
    from = at + secret.length;
  }
  return out;
}

const covers = (spans: Reading['spans'], p: { start: number; end: number }): boolean => {
  for (let i = p.start; i < p.end; i++) if (!spans.some((s) => s.start <= i && i < s.end)) return false;
  return true;
};

export const byCode: Reader = (text) => {
  const spans = recognise(text);
  return { spans, asked: suspect(text) };
};

/** A secret counts as found only when every character of it is gone. */
export function score(cases: readonly Case[], read: Reader = byCode): Score {
  const s: Score = {
    ...{ messages: 0, secrets: 0, missed: 0, missedButAsked: 0, dropped: 0, clean: 0, falseCatches: 0 },
    ...{ cleanAsked: 0, extra: 0, missedCases: [], falseCases: [] },
  };
  for (const c of cases) {
    const { spans, asked } = read(c.text);
    if (c.cut.length === 0) {
      s.clean++;
      if (spans.length > 0) {
        s.falseCatches++;
        s.falseCases.push(c.id);
      } else if (asked) s.cleanAsked++;
      continue;
    }
    s.messages++;
    const where = places(c);
    const codes = onlyAsCode(c.text);
    for (const p of where) {
      s.secrets++;
      if (!covers(spans, p)) {
        s.missed++;
        if (asked) s.missedButAsked++;
        s.missedCases.push(c.id);
      } else if (codes.some((k) => k.start <= p.start && k.end >= p.end)) s.dropped++;
    }
    s.extra += spans.filter((sp) => !where.some((p) => sp.start < p.end && p.start < sp.end)).length;
  }
  return s;
}

const share = (n: number, of: number): string => (of === 0 ? 'n/a' : `${((100 * n) / of).toFixed(1)}`);

export function line(name: string, s: Score): string {
  return [
    name.padEnd(26),
    `secrets ${String(s.secrets).padStart(3)}`,
    `missed ${String(s.missed).padStart(3)} (${share(s.missed, s.secrets)} in 100)`,
    `clean ${String(s.clean).padStart(3)}`,
    `false ${String(s.falseCatches).padStart(2)} (${share(s.falseCatches, s.clean)} in 100)`,
    `extra ${s.extra}`,
    `dropped ${s.dropped}`,
  ].join('  ');
}
