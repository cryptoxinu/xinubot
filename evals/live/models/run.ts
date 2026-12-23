import type { TestContext } from 'node:test';
import type { ModelInfo, Wire } from '../../../daemon/src/models/types.ts';
import { type CacheStudy, studyCache } from './cache.ts';
import { CASES, type Case, type Try } from './cases.ts';
import { type LiveLab, ROLES, type ProviderSpec, type Role, liveLab } from './lab.ts';
import type { Ledger } from './ledger.ts';
import { askRaw, asks } from './raw.ts';

export type Part = 'contract' | 'study' | 'cache';
export const PARTS: readonly Part[] = ['contract', 'study', 'cache'];
const ATTEMPTS = 3;

/** `pending`: another lane owns the call, and its result comes from there. */
type Result = 'pass' | 'fail' | 'unsupported' | 'recorded' | 'not run' | 'pending';
/** What is kept: ids, results, numbers and codes. No prompt, no answer, no header. */
export interface Row {
  provider: string;
  role: Role;
  model: string;
  id: string;
  kind: Case['kind'];
  result: Result;
  /** One for each try. A case that passes only sometimes has failed. */
  tries: ('pass' | 'fail')[];
  seen?: Record<string, string | number>;
}
export interface ProviderReport {
  provider: string;
  models: Partial<Record<Role, string>>;
  rows: Row[];
  cache?: CacheStudy | { verdict: 'not run' };
  tokensPerByte?: { median: number; highest: number };
  medianMs?: { firstText?: number; abort?: number };
  /** Why nothing, or not all, was run. */
  trouble?: string;
}

const median = (v: number[]): number | undefined => v.toSorted((a, b) => a - b)[Math.floor(v.length / 2)];
const words = (e: unknown): string => (e instanceof Error ? (e.message.split('\n')[0] ?? '') : 'unknown');

export interface RunOptions {
  t: Pick<TestContext, 'after'>;
  providers: { spec: ProviderSpec; key: string | null }[];
  ledger: Ledger;
  parts: readonly Part[];
  roles: readonly Role[];
  quietMinutes: number[];
  pause: (minutes: number) => Promise<void>;
  salt: string;
  /** What a person at the terminal may see; nothing of it is stored. */
  tell: (line: string) => void;
  /** Hears of each case before it runs; the test with the fake provider writes its script here. */
  before?: (lab: LiveLab, what: Case | 'raw' | 'cache', m: ModelInfo) => void;
}

async function one(o: RunOptions, c: Try, role: Role, k: Case): Promise<Row> {
  const { lab, model } = c;
  const row: Row = {
    ...{ provider: lab.spec.slug, role, model: model.model, id: k.id, kind: k.kind },
    ...{ result: 'not run', tries: [] },
  };
  if (k.needs !== undefined && !model.capabilities.includes(k.needs))
    return { ...row, result: 'unsupported' };
  const tries = k.kind === 'study' ? 1 : ATTEMPTS;
  for (let n = 1; n <= tries && !o.ledger.full; n++) {
    if (!(await lab.rested())) {
      o.tell(`${lab.spec.slug} ${k.id}: the provider asks for a longer pause`);
      break;
    }
    try {
      o.before?.(lab, k, model);
      const seen = await k.run(c);
      row.tries.push('pass');
      if (seen !== undefined) row.seen = seen;
      break;
    } catch (e) {
      if (o.ledger.full) break;
      row.tries.push('fail');
      o.tell(`${lab.spec.slug} ${model.model} ${k.id}, try ${n}: ${words(e)}`);
    }
  }
  if (o.ledger.full || row.tries.length === 0) row.result = 'not run';
  else if (row.tries.includes('fail')) row.result = 'fail';
  else row.result = k.kind === 'study' ? 'recorded' : 'pass';
  o.tell(`${lab.spec.slug} ${role} ${k.id}: ${row.result}`);
  return row;
}

/** The provider's own search is the call of L16, never one of the model layer. */
const SEARCH = {
  id: 'O03',
  kind: 'optional',
  result: 'pending',
  tries: [],
  seen: { from: 'L16' },
} satisfies Partial<Row>;

/** One provider: all cases on the cheapest model, the short set on the others, the strongest last. */
async function provider(o: RunOptions, lab: LiveLab, report: ProviderReport, role: Role): Promise<void> {
  const model = lab.roles[role];
  if (model === undefined) return;
  report.models[role] = model.model;
  const named = { provider: lab.spec.slug, role, model: model.model };
  const run = async (c: Try, k: Case): Promise<void> => {
    report.rows.push(await one(o, c, role, k));
  };
  const c: Try = { lab, model, ref: { provider: lab.spec.slug, model: model.model } };
  const cases = CASES.filter((k) => o.parts.includes(k.kind === 'study' ? 'study' : 'contract'));
  for (const k of cases) {
    if (role !== 'background' && k.short !== true) continue;
    // The cheapest model may lack a capability that another one has; the case then runs on the cheapest that has it.
    const has = (m: ModelInfo): boolean => k.needs === undefined || m.capabilities.includes(k.needs);
    const other = has(model) ? undefined : [lab.roles.main, lab.roles.writing].find((m) => m && has(m));
    const stands = role === 'background' && k.short !== true && other !== undefined;
    await run(stands ? { ...c, model: other, ref: { ...c.ref, model: other.model } } : c, k);
  }
  if (role === 'background' && o.parts.includes('contract')) report.rows.push({ ...SEARCH, ...named });
  if (o.parts.includes('study')) {
    if (!o.ledger.full) o.before?.(lab, 'raw', model);
    const seen: Record<string, string> = {};
    let answered = true;
    for (const a of asks(lab.spec.wire, model.capabilities.includes('reasoning'))) {
      try {
        seen[a.id] = await askRaw(lab, model, a);
        if (seen[a.id]?.startsWith('no answer') === true) answered = false;
      } catch (e) {
        seen[a.id] = `not sent: ${words(e)}`;
        answered = false;
        if (o.ledger.full) break;
      }
    }
    const result = answered ? ('recorded' as const) : ('not run' as const);
    report.rows.push({ ...named, id: 'K01', kind: 'study', result, tries: answered ? ['pass'] : [], seen });
    o.tell(`${lab.spec.slug} ${role} K01: ${result}`);
  }
  if (role === 'background' && o.parts.includes('cache')) {
    report.cache = { verdict: 'not run' };
    if (o.ledger.full) return;
    try {
      o.before?.(lab, 'cache', model);
      report.cache = await studyCache(c, o);
      o.tell(`${lab.spec.slug} cache: ${report.cache.verdict}`);
    } catch (e) {
      o.tell(`${lab.spec.slug} cache: ${words(e)}`);
    }
  }
}

/** All providers side by side, role after role, so that a stop at the cap costs the least. */
export async function runAll(o: RunOptions): Promise<ProviderReport[]> {
  const made: { lab: LiveLab | null; report: ProviderReport }[] = [];
  // One after the other: a daemon that starts replaces the routes of the process, and each lab asks for its own.
  for (const { spec, key } of o.providers) {
    const report: ProviderReport = { provider: spec.slug, models: {}, rows: [] };
    let lab: LiveLab | null = null;
    try {
      lab = await liveLab(o.t, { spec, key, ledger: o.ledger });
      if (lab.roles.background === undefined)
        report.trouble = 'no model has a price; name its models and their prices in the settings file';
    } catch (e) {
      report.trouble = words(e);
    }
    made.push({ lab, report });
  }
  for (const role of ROLES.filter((r) => o.roles.includes(r)))
    await Promise.all(
      made.map(async ({ lab, report }) => {
        if (lab !== null && report.trouble === undefined) await provider(o, lab, report, role);
      }),
    );
  for (const { lab, report } of made) {
    if (lab === null) continue;
    const { ratios, firstTextMs, abortMs } = lab.measured;
    const [middle, first, abort] = [median(ratios), median(firstTextMs), median(abortMs)];
    if (middle !== undefined)
      report.tokensPerByte = {
        ...{ median: Number(middle.toFixed(3)), highest: Number(Math.max(...ratios).toFixed(3)) },
      };
    report.medianMs = {
      ...(first === undefined ? {} : { firstText: Math.round(first) }),
      ...(abort === undefined ? {} : { abort: Math.round(abort) }),
    };
  }
  return made.map((m) => m.report);
}

/** What a run was asked for. A release needs all parts on all roles of all providers. */
export interface Wanted {
  providers: readonly Pick<ProviderSpec, 'slug' | 'wire'>[];
  parts: readonly Part[];
  roles: readonly Role[];
}

/** Whether each row that this run owes is there and good. What was not run, or not sent, is no evidence. */
export function passed(reports: readonly ProviderReport[], want: Wanted): boolean {
  const { parts } = want;
  const good = (r: ProviderReport, wire: Wire): boolean => {
    const row = (role: Role, id: string, ...fine: Result[]): boolean => {
      const found = r.rows.filter((x) => x.role === role && x.id === id);
      return found.length === 1 && found.every((x) => fine.includes(x.result));
    };
    const rows = want.roles.every((role) => {
      if (r.models[role] === undefined) return false;
      const cases = CASES.filter((k) => parts.includes(k.kind === 'study' ? 'study' : 'contract'))
        .filter((k) => role === 'background' || k.short === true)
        .every((k) => {
          const lack: Result[] = k.needs === undefined ? [] : ['unsupported'];
          return row(role, k.id, k.kind === 'study' ? 'recorded' : 'pass', ...lack);
        });
      const search = role !== 'background' || !parts.includes('contract') || row(role, 'O03', 'pending');
      return cases && search && (!parts.includes('study') || row(role, 'K01', 'recorded'));
    });
    // Only a compatible endpoint may leave its count of cached tokens out.
    const cache =
      r.cache?.verdict === 'pass' || (r.cache?.verdict === 'unknown' && wire === 'openai_compatible');
    const owes = parts.includes('cache') && want.roles.includes('background');
    return r.trouble === undefined && rows && (!owes || cache);
  };
  return (
    want.providers.length > 0 &&
    want.providers.every(({ slug, wire }) => {
      const own = reports.filter((r) => r.provider === slug);
      return own.length === 1 && own.every((r) => good(r, wire));
    })
  );
}

const share = (s: number | null): string => (s === null ? 'not stated' : s.toFixed(3));

export function table(reports: ProviderReport[]): string {
  const lines = ['| Provider | Role | Model | Case | Result | Seen |', '|---|---|---|---|---|---|'];
  for (const r of reports) {
    for (const x of r.rows) {
      const seen = Object.entries(x.seen ?? {}).map(([k, v]) => `${k}: ${v}`);
      const tries = x.tries.length > 1 ? ` (${x.tries.join(', ')})` : '';
      lines.push(
        `| ${x.provider} | ${x.role} | ${x.model} | ${x.id} | ${x.result}${tries} | ${seen.join('; ')} |`,
      );
    }
    if (r.cache !== undefined) {
      const c = r.cache;
      const seen =
        'shares' in c
          ? `prefix ${c.prefixTokens} tokens; shares ${c.shares.map(share).join(' ')}; changed ${c.changed.map(share).join(' ')}; quiet ${
              Object.entries(c.quiet)
                .map(([k, v]) => `${k} ${share(v)}`)
                .join(', ') || 'not run'
            }`
          : '';
      lines.push(
        `| ${r.provider} | background | ${r.models.background ?? ''} | O02 | ${c.verdict} | ${seen} |`,
      );
    }
    if (r.trouble !== undefined) lines.push(`| ${r.provider} | | | all | not run | ${r.trouble} |`);
  }
  return lines.join('\n');
}
