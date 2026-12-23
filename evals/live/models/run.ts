import type { TestContext } from 'node:test';
import type { ModelInfo } from '../../../daemon/src/models/types.ts';
import { type CacheStudy, studyCache } from './cache.ts';
import { CASES, type Case, type Try } from './cases.ts';
import { type LiveLab, ROLES, type ProviderSpec, type Role, liveLab } from './lab.ts';
import type { Ledger } from './ledger.ts';
import { askRaw, asks } from './raw.ts';

export type Part = 'contract' | 'study' | 'cache';
export const PARTS: readonly Part[] = ['contract', 'study', 'cache'];
const ATTEMPTS = 3;

type Result = 'pass' | 'fail' | 'unsupported' | 'recorded' | 'not run';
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

/** One provider: all cases on the cheapest model, the short set on the others, the strongest last. */
async function provider(o: RunOptions, lab: LiveLab, report: ProviderReport, role: Role): Promise<void> {
  const model = lab.roles[role];
  if (model === undefined) return;
  report.models[role] = model.model;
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
  if (o.parts.includes('study') && !o.ledger.full) {
    o.before?.(lab, 'raw', model);
    const seen: Record<string, string> = {};
    for (const a of asks(lab.spec.wire, model.capabilities.includes('reasoning'))) {
      if (o.ledger.full) break;
      try {
        seen[a.id] = await askRaw(lab, model, a);
      } catch (e) {
        seen[a.id] = `not sent: ${words(e)}`;
      }
    }
    const row = { provider: lab.spec.slug, role, model: model.model, id: 'K01', kind: 'study' as const };
    report.rows.push({ ...row, result: 'recorded', tries: ['pass'], seen });
    o.tell(`${lab.spec.slug} ${role} K01: recorded`);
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
  const made = await Promise.all(
    o.providers.map(async ({ spec, key }) => {
      const report: ProviderReport = { provider: spec.slug, models: {}, rows: [] };
      try {
        const lab = await liveLab(o.t, { spec, key, ledger: o.ledger });
        if (lab.roles.background === undefined)
          report.trouble = 'no model has a price; name its models and their prices in the settings file';
        return { lab, report };
      } catch (e) {
        report.trouble = words(e);
        return { lab: null, report };
      }
    }),
  );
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

/** Every baseline case passed, every optional one where the model has what it needs, and no share is under the gate. */
export function passed(reports: ProviderReport[]): boolean {
  return (
    reports.length > 0 &&
    reports.every(
      (r) =>
        r.trouble === undefined &&
        r.cache?.verdict !== 'fail' &&
        r.cache?.verdict !== 'not run' &&
        r.rows.length > 0 &&
        r.rows.every((x) => ['pass', 'recorded', 'unsupported'].includes(x.result)),
    )
  );
}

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
          ? `prefix ${c.prefixTokens} tokens; shares ${c.shares.join(' ')}; changed ${c.changed.join(' ')}; quiet ${JSON.stringify(c.quiet)}`
          : '';
      lines.push(
        `| ${r.provider} | background | ${r.models.background ?? ''} | O02 | ${c.verdict} | ${seen} |`,
      );
    }
    if (r.trouble !== undefined) lines.push(`| ${r.provider} | | | all | not run | ${r.trouble} |`);
  }
  return lines.join('\n');
}
