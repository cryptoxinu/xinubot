import type { JsonObject } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';

/** Who pays for a sign-in on the computer of another person (R-248). */
export type Payer = 'self' | 'operator';
/** What the person signed of one sign-in, in the entry of its provider, by the id of the sign-in. */
export interface Paid {
  by: Payer;
  /** The account that the service reports, as the person was shown it. Null: this service does not say. */
  account: string | null;
  at: number;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Null: nobody has said it, or not in a form that counts. */
export function paidIn(entry: unknown, profile: string): Paid | null {
  const all = isObject(entry) ? entry['paidBy'] : undefined;
  const said = isObject(all) ? all[profile] : undefined;
  if (!isObject(said)) return null;
  const { by, account, at } = said;
  if ((by !== 'self' && by !== 'operator') || typeof at !== 'number') return null;
  if (account !== null && typeof account !== 'string') return null;
  return { by, account, at };
}
/** The entry with this in it. What was said of the others stays. */
export function withPaid(entry: JsonObject, profile: string, paid: Paid): JsonObject {
  const all = entry['paidBy'];
  return { ...entry, paidBy: { ...(isObject(all) ? all : {}), [profile]: { ...paid } } };
}

const sinceKey = (what: string): string => `signed_in_at:${what}`;
/** `what`: the id of the sign-in of a plan, or the name under which a key is kept. Whoever it belongs to is asked anew. */
export const noteSignIn = (t: Tx, what: string, now: number): void =>
  putMeta(t, sinceKey(what), String(now), now);

/** The sign-in is gone, so nothing says any more when it was made. */
export function forgetSignIn(t: Tx, profile: string): void {
  t.prepare('DELETE FROM meta WHERE key = ? OR (key GLOB ? AND substr(key, -length(?)) = ?)').run([
    ...[sinceKey(profile), sinceKey('provider.*'), `.${profile}`, `.${profile}`],
  ]);
}

interface Kept {
  slug?: unknown;
  keyName?: unknown;
  kind?: unknown;
  runtime?: unknown;
}
function keptOf(r: Reader, profile: string): Kept {
  const row = r.prepare('SELECT config FROM accounts WHERE id = ?').get([profile]);
  return (JSON.parse(String(row?.['config'] ?? '{}')) as { provider?: Kept }).provider ?? {};
}
export function signedInAt(r: Reader, profile: string): number {
  const { slug, keyName } = keptOf(r, profile);
  const key = typeof keyName === 'string' ? keyName : `provider.${String(slug)}.${profile}`;
  return Math.max(...[profile, key].map((what) => Number(metaOf(r, sinceKey(what)) ?? 0)));
}
/** Whether the person has said, since the last sign-in, whose account it is and who pays, and whether it may be here. */
export function isPaidFor(r: Reader, entry: unknown, profile: string): boolean {
  const paid = paidIn(entry, profile);
  const { kind, runtime } = keptOf(r, profile);
  if (kind === 'plan_login' && !isPlanOffered(runtime)) return false;
  return paid !== null && paid.at > signedInAt(r, profile);
}

/** The terms of the others do not allow their plan on the computer of another person (R-565, R-638). */
export const isPlanOffered = (runtime: unknown): boolean => runtime === 'claude';
export const NOT_HERE = 'the terms of this plan do not allow it on the computer of another person';

/** Whether all of this applies: at a computer of the own nobody has to say who pays. */
export const isHosted = (h: Pick<Host, 'optional'>): boolean => h.optional('installation')?.hosted() === true;
