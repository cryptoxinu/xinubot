import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { ModelInfo, Wire } from '../../../daemon/src/models/types.ts';
import { type CacheStudy, studyCache, wholeStudy } from './cache.ts';
import { CASES, type Case, Incomplete, type Try } from './cases.ts';
import { type LiveLab, ROLES, type ProviderSpec, type Role, liveLab } from './lab.ts';
import type { Ledger } from './ledger.ts';
import { askRaw, asks, shows } from './raw.ts';

export type Part = 'contract' | 'study' | 'cache';
export const PARTS: readonly Part[] = ['contract', 'study', 'cache'];
const ATTEMPTS = 3;

/**
 * `incomplete`: nothing was learned, because no request left or no telling answer came back. `unsupported`: the model
 * or the server lacks what the case needs. `pending`: another lane owns the call, and its result comes from there.
 */
type Result = 'pass' | 'fail' | 'incomplete' | 'unsupported' | 'recorded' | 'not run' | 'pending';
/** What is kept: ids, results, numbers and codes. No prompt, no answer, no header. A refusal of K01 that nobody could read has its words. */
export interface Row {
  provider: string;
  role: Role;
  model: string;
  id: string;
  kind: Case['kind'];
  result: Result;
  /** One for each try. A case that passes only sometimes has failed. */
  tries: ('pass' | 'fail')[];
  /** Requests that left for it. */
  sent: number;
  seen?: Record<string, string | number>;
}
type Model = Pick<ModelInfo, 'model' | 'capabilities' | 'efforts'>;
interface Offered {
  key: boolean;
  roles: Partial<Record<Role, Model>>;
}
export interface ProviderReport {
  provider: string;
  models: Partial<Record<Role, string>>;
  /** What the chosen model of each role can do, and whether the server takes a key. */
  offered: Offered;
  rows: Row[];
  cache?: CacheStudy | { verdict: 'not run' };
  tokensPerByte?: { median: number; highest: number };
  medianMs?: { firstText?: number; abort?: number };
  /** Why nothing, or not all, was run. */
  trouble?: string;
}

const median = (v: number[]): number | undefined => v.toSorted((a, b) => a - b)[Math.floor(v.length / 2)];
/** Our own words alone: any other message can quote what a provider or a model said. */
export function words(e: unknown): string {
  if (e instanceof XinuError) return e.message;
  if (e instanceof assert.AssertionError)
    return e.generatedMessage ? 'the answer was not the expected one' : e.message;
  return `an unexpected error (${e instanceof Error ? e.name : typeof e})`;
}

/**
 * The model that a case runs on. The cheapest may lack a capability that another one has; the case then runs on the
 * cheapest that has it. Null: none has it, or the server takes no key.
 */
function modelFor(k: Case, role: Role, { key, roles }: Offered): Model | null {
  const has = (m: Model | undefined): boolean =>
    m !== undefined && (k.needs === undefined || m.capabilities.includes(k.needs));
  if (k.withKey === true && !key) return null;
  const others = role === 'background' && k.short !== true ? [roles.main, roles.writing] : [];
  return [roles[role], ...others].find(has) ?? null;
}
const casesOf = (parts: readonly Part[], role: Role): Case[] =>
  CASES.filter((k) => parts.includes(k.kind === 'study' ? 'study' : 'contract')).filter(
    (k) => role === 'background' || k.short === true,
  );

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
    ...{ result: 'not run', tries: [], sent: 0 },
  };
  const before = lab.sent;
  let telling = true;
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
      if (e instanceof Incomplete) telling = false;
      o.tell(`${lab.spec.slug} ${model.model} ${k.id}, try ${n}: ${words(e)}`);
    }
  }
  row.sent = lab.sent - before;
  if (o.ledger.full || row.tries.length === 0) row.result = 'not run';
  else if (!telling || (row.sent === 0 && k.offline !== true)) row.result = 'incomplete';
  else if (row.tries.includes('fail')) row.result = 'fail';
  else row.result = k.kind === 'study' ? 'recorded' : 'pass';
  if (row.result === 'recorded' && k.shown?.(row, model) === false) row.result = 'incomplete';
  o.tell(`${lab.spec.slug} ${role} ${k.id}: ${row.result}`);
  return row;
}

/** The provider's own search is the call of L16, never one of the model layer. */
const SEARCH = {
  id: 'O03',
  kind: 'optional',
  result: 'pending',
  tries: [],
  sent: 0,
  seen: { from: 'L16' },
} satisfies Partial<Row>;

/** One provider: all cases on the cheapest model, the short set on the others, the strongest last. */
async function provider(o: RunOptions, lab: LiveLab, report: ProviderReport, role: Role): Promise<void> {
  const model = lab.roles[role];
  if (model === undefined) return;
  report.models[role] = model.model;
  const named = { provider: lab.spec.slug, role, model: model.model };
  const c: Try = { lab, model, ref: { provider: lab.spec.slug, model: model.model } };
  for (const k of casesOf(o.parts, role)) {
    const found = modelFor(k, role, report.offered);
    const stand = ROLES.map((r) => lab.roles[r]).find((m) => m !== undefined && m.model === found?.model);
    if (stand === undefined)
      report.rows.push({ ...named, id: k.id, kind: k.kind, result: 'unsupported', tries: [], sent: 0 });
    else
      report.rows.push(await one(o, { ...c, model: stand, ref: { ...c.ref, model: stand.model } }, role, k));
  }
  if (role === 'background' && o.parts.includes('contract')) report.rows.push({ ...SEARCH, ...named });
  if (o.parts.includes('study')) {
    if (!o.ledger.full) o.before?.(lab, 'raw', model);
    const seen: Record<string, string> = {};
    const list = asks(lab.spec.wire, model.capabilities.includes('reasoning'));
    const told: string[] = [];
    let sent = 0;
    for (const a of list) {
      try {
        const { said, telling } = await askRaw(lab, model, a);
        seen[a.id] = said;
        sent += 1;
        if (telling) told.push(a.id);
      } catch (e) {
        seen[a.id] = `not sent: ${words(e)}`;
        if (o.ledger.full) break;
      }
    }
    // The first one asks for nothing unusual: when it is refused too, the others say nothing about their controls.
    const whole = told.length === list.length && seen['choice.auto']?.startsWith('accepted') === true;
    const result = whole ? 'recorded' : 'incomplete';
    report.rows.push({
      ...{ ...named, id: 'K01', kind: 'study', result, tries: [whole ? 'pass' : 'fail'], sent, seen },
    });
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
    const offered: Offered = { key: spec.auth !== 'none', roles: {} };
    const report: ProviderReport = { provider: spec.slug, models: {}, offered, rows: [] };
    let lab: LiveLab | null = null;
    try {
      lab = await liveLab(o.t, { spec, key, ledger: o.ledger });
      for (const [role, { model, capabilities, efforts }] of Object.entries(lab.roles) as [Role, ModelInfo][])
        offered.roles[role] = { model, capabilities, efforts };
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
  quietMinutes: readonly number[];
}

/** Whether each row that this run owes is there and shows what it is for. The word beside it is not taken for that. */
export function passed(reports: readonly ProviderReport[], want: Wanted): boolean {
  const { parts } = want;
  const good = (r: ProviderReport, wire: Wire): boolean => {
    const row = (role: Role, id: string, fine: (x: Row) => boolean): boolean => {
      const found = r.rows.filter((x) => x.role === role && x.id === id);
      return found.length === 1 && found.every(fine);
    };
    const proven = (x: Row, model: string | undefined, result: Result): boolean =>
      x.result === result && x.model === model && x.tries.length > 0 && !x.tries.includes('fail');
    const rows = want.roles.every((role) => {
      const own = r.offered.roles[role]?.model;
      if (own === undefined || r.models[role] !== own) return false;
      const cases = casesOf(parts, role).every((k) =>
        row(role, k.id, (x) => {
          const model = modelFor(k, role, r.offered);
          if (model === null) return x.result === 'unsupported';
          const result = k.kind === 'study' ? 'recorded' : 'pass';
          const left = k.offline === true || x.sent > 0;
          return proven(x, model.model, result) && left && k.shown?.(x, model) !== false;
        }),
      );
      const search =
        role !== 'background' ||
        !parts.includes('contract') ||
        row(role, 'O03', (x) => x.result === 'pending');
      const controls = asks(wire, r.offered.roles[role]?.capabilities.includes('reasoning') === true);
      const raw = (x: Row): boolean =>
        proven(x, own, 'recorded') &&
        x.sent === controls.length &&
        controls.every((a) => shows(a, x.seen?.[a.id]));
      return cases && search && (!parts.includes('study') || row(role, 'K01', raw));
    });
    // A provider that states no cached tokens cannot be judged by them, whatever its format.
    const { cache } = r;
    const kept = cache !== undefined && 'shares' in cache && wholeStudy(cache, want.quietMinutes);
    const owes = parts.includes('cache') && want.roles.includes('background');
    return r.trouble === undefined && rows && (!owes || (kept && cache.verdict !== 'fail'));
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
