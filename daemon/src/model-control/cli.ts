/**
 * The presentation for the `xinu models` CLI (behaviour rule 1, surfaces). These are pure functions from the resolver,
 * the profile state and the usage view to the lines the CLI prints; the command dispatch and its wiring to L02's CLI
 * framework are added when that lane is present (L40-CR). No secret or login token is ever shown: profiles are named by
 * provider and profile id and their state only.
 */
import type { ProfileState } from '../models/types.ts';
import { refLabel } from './labels.ts';
import type { Resolved } from './types.ts';
import type { ProfileUsage } from './usage-view.ts';

/** Micro-dollars to a plain dollar string, e.g. 1_234_500 -> "$1.23". */
export const formatMicro = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;

export function renderProfiles(profiles: ProfileState[]): string[] {
  if (profiles.length === 0) return ['No provider profiles are set up.'];
  return profiles.map((p) => {
    const left =
      p.quota?.tokens?.left !== undefined
        ? `${p.quota.tokens.left} tokens left`
        : p.creditLeftMicro !== undefined
          ? `${formatMicro(p.creditLeftMicro)} credit left`
          : 'no limit reported';
    const reset = p.until !== undefined ? `, resets ${new Date(p.until).toISOString()}` : '';
    return `${p.provider}/${p.profile}  [${p.state}]  ${left}${reset}`;
  });
}

export function renderResolved(r: Resolved): string[] {
  if (r.outcome !== 'ok') {
    const skips = (r.skipped ?? []).map((s) => `  - ${refLabel(s.ref)}: ${s.why} (${s.detail})`);
    return [r.why, ...skips];
  }
  const order = r.chain.map(refLabel).join(' -> ');
  return [r.why, `mode: ${r.mode}`, `chain: ${order}`];
}

export function renderUsage(view: ProfileUsage[]): string[] {
  if (view.length === 0) return ['No usage to show.'];
  return view.map((u) => {
    const left =
      u.quota?.tokens?.left !== undefined
        ? `${u.quota.tokens.left} tokens left`
        : u.creditLeftMicro !== undefined
          ? `${formatMicro(u.creditLeftMicro)} credit left`
          : 'no limit reported';
    const shared =
      u.sharedCreditLeftMicro !== undefined
        ? `, ${formatMicro(u.sharedCreditLeftMicro)} shared across the provider`
        : '';
    const provider = `provider today ${formatMicro(u.providerCostTodayMicro)}, month ${formatMicro(u.providerCostMonthMicro)}`;
    return `${u.provider}/${u.profile}  [${u.state}]  ${left}${shared}  (${provider}; per-profile cost not available)`;
  });
}
