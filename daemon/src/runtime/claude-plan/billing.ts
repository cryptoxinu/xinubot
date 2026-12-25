/**
 * Whether a plan sign-in's billing is proven safe to run on (R-147, audit LN-4). Like {@link signedTrains}, the owner's
 * answer is a signed fact, not a guess: it lives in the same `provider_entry` items the space policy reads. The owner
 * signs, for the sign-in's provider, that the login "bills my plan; paid extra use is switched off" — a `billing`
 * object `{ plan: true, overage: false }` on the signed entry. BOTH words are required: a statement that says only
 * `{ plan: true }` and stays silent on overage does not prove paid use is off, so it is not plan-safe. Without such a
 * full signed statement the lane cannot be certain the turn would not spend real dollars, so admission refuses and the
 * bot falls to its next model.
 *
 * It is read live on every turn, because the owner can turn overage on or swap the login between turns; and a frame
 * that reports paid use lapses it through the breaker (see `module.ts` `reportBillingLapsed`), which admission sees as
 * the sign-in being held, not through this reader.
 */
import type { Json } from '@xinu/proto';
import { itemsInForce } from '../../policy/signed-items.ts';
import type { SqlDriver, Store, Tx } from '../../store/index.ts';
import type { BillingStatus } from './admission.ts';
import type { SdkAccount } from './transport.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** A signed `billing` statement on a provider entry: the login draws on the plan, and whether paid overage is on. */
interface SignedBilling {
  plan?: Json;
  overage?: Json;
}

/** Where the time of a billing lapse is kept for an account, so the pause survives a restart (LN-23). */
const lapseKey = (profile: string): string => `plan_billing_lapse:${profile}`;

/**
 * Record that paid use lapsed this account's plan-only billing at `now`. The pause stands until the owner signs a
 * plan-only statement after this time — no timer ends it (LN-23). Kept in `meta`, so it outlives a restart.
 */
export function lapseBilling(t: Tx, profile: string, now: number): void {
  t.prepare(
    'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run([lapseKey(profile), JSON.stringify(now), now]);
}

/** Where the last signed-in identity this account's lane saw is kept, so a login swap is caught across runs (LN-4). */
const accountKey = (profile: string): string => `plan_account:${profile}`;

/**
 * Remember the identity (owner email and organization) the lane's child reported for this account at open. Each run
 * uses a fresh runtime object, so the in-memory comparison catches a swap only within one run; keeping the last identity
 * in `meta` lets a new run compare against the one the run before it saw, so a login swapped between runs still lapses
 * the plan-only billing (LN-4). Only the two identity fields are stored; a blank field is kept as absent.
 */
export function rememberAccount(t: Tx, profile: string, account: SdkAccount, now: number): void {
  const identity: SdkAccount = {
    ...(account.email === undefined ? {} : { email: account.email }),
    ...(account.organization === undefined ? {} : { organization: account.organization }),
  };
  t.prepare(
    'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run([accountKey(profile), JSON.stringify(identity), now]);
}

/** The last signed-in identity this account's lane saw, across runs, or null if none was ever recorded (LN-4). */
export function lastAccount(r: Reader, profile: string): SdkAccount | null {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([accountKey(profile)]);
  if (row === undefined) return null;
  const parsed = JSON.parse(String(row['value'])) as SdkAccount;
  return parsed;
}

/** The time paid use last lapsed this account's plan-only billing, or null if it never has. */
function lapsedAt(r: Reader, profile: string): number | null {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([lapseKey(profile)]);
  return row === undefined ? null : (JSON.parse(String(row['value'])) as number);
}

/**
 * Whether a plan-only billing statement for this provider was signed strictly after `after`. Read through
 * `itemsInForce`, the one sanctioned reader of the policy table, so the statement's signature is checked and no code
 * outside `signed-items.ts` queries the policy table directly.
 */
function reSignedAfter(r: Reader, provider: string, after: number): boolean {
  return itemsInForce(r, 'provider_entry').some((e) => {
    if (e.trust !== 'in_force' || !e.key.endsWith(`/${provider}`) || e.since <= after) return false;
    const billing = (e.value as { billing?: SignedBilling } | null)?.billing;
    return billing?.plan === true && billing.overage === false;
  });
}

/** The refusing default: nothing signed, so the lane cannot prove the turn stays on the plan. */
const UNPROVEN: BillingStatus = { planOnly: false, overageEnabled: false };

/**
 * Reads the owner's signed billing statement for the provider behind a profile (account) id. Returns `planOnly` true
 * only when a signed entry states BOTH that the login bills the plan AND that paid overage is off (`plan === true` and
 * `overage === false`); a statement silent on overage does not count, so an unproven login falls to the next model.
 * `overageEnabled` true when any signed entry says paid overage is on (conservative: any "on" wins).
 */
export function signedBilling(store: () => Store): (profile: string) => BillingStatus {
  return (profile) =>
    store().readTx((r) => {
      const row = r.prepare('SELECT config FROM accounts WHERE id = ?').get([profile]);
      const config = JSON.parse(String(row?.['config'] ?? '{}')) as { provider?: { slug?: unknown } };
      const provider = config.provider?.slug;
      if (typeof provider !== 'string') return UNPROVEN;
      const signed = itemsInForce(r, 'provider_entry').filter(
        (e) => e.key.endsWith(`/${provider}`) && e.trust === 'in_force',
      );
      const billings = signed
        .map((e) => (e.value as { billing?: SignedBilling } | null)?.billing)
        .filter((b): b is SignedBilling => b !== undefined && b !== null);
      const overageEnabled = billings.some((b) => b.overage === true);
      // Plan-safe only on a full statement: plan on AND overage explicitly off, and no entry turning overage on.
      const planOnly = billings.some((b) => b.plan === true && b.overage === false) && !overageEnabled;
      if (!planOnly) return { planOnly: false, overageEnabled };
      // A frame that reported paid use lapsed this account's plan-only billing. The pause stands until the owner signs a
      // plan-only statement anew — no timer clears it — so an unchanged old statement does not quietly let the plan run
      // again and spend real dollars (LN-23). Survives a restart: the lapse time is kept in `meta`.
      const lapsed = lapsedAt(r, profile);
      if (lapsed !== null && !reSignedAfter(r, provider, lapsed)) return { planOnly: false, overageEnabled };
      return { planOnly: true, overageEnabled };
    });
}
