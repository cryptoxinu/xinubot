import type { SqlDriver, Tx } from '../store/index.ts';

/**
 * The models that a vendor has refused to a plan, for each sign-in with the time of it. A plan can grow without anybody
 * signing in again and nobody tells us, so a refusal holds for a day and is then tried once more.
 */
const HOLDS_MS = 24 * 60 * 60_000;
const keyOf = (profile: string): string => `plan_refused:${profile}`;

function refusals(r: Pick<SqlDriver, 'prepare'>, profile: string): Record<string, number> {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([keyOf(profile)]);
  return row === undefined ? {} : (JSON.parse(String(row['value'])) as Record<string, number>);
}

export function refuseInPlan(t: Tx, o: { profile: string; model: string; now: number }): void {
  const value = JSON.stringify({ ...refusals(t, o.profile), [o.model]: o.now });
  t.prepare(
    'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run([keyOf(o.profile), value, o.now]);
}

export function isRefusedInPlan(
  r: Pick<SqlDriver, 'prepare'>,
  o: { profile: string; model: string; now: number },
): boolean {
  const all = refusals(r, o.profile);
  const at = Object.hasOwn(all, o.model) ? all[o.model] : undefined;
  return at !== undefined && o.now - at < HOLDS_MS;
}

/** Whoever signs in next can have another plan. */
export function forgetRefusals(t: Tx, profile: string): void {
  t.prepare('DELETE FROM meta WHERE key = ?').run([keyOf(profile)]);
}
