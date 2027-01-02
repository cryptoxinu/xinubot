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
import { identityKey } from '../../connections/identity.ts';
import { maskedAddress } from '../../models/plan-door.ts';
import type { PlanRuntime } from '../../models/types.ts';
import { itemsInForce } from '../../policy/signed-items.ts';
import { restoredAt } from '../../restore/restored.ts';
import type { SqlDriver, Store, Tx } from '../../store/index.ts';
import type { BillingStatus } from './admission.ts';
import { forgetKnown } from './known.ts';
import type { SdkAccount } from './transport.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/**
 * A signed `billing` statement on a provider entry: the login draws on the plan, whether paid overage is on, and which
 * account the statement is about. Two logins of one vendor can stand in one space, so a plan-only statement is tied to a
 * single account by `account` (the `accounts` row id); a statement that names a different account does not free this one
 * (LN-34).
 */
interface SignedBilling {
  plan?: Json;
  overage?: Json;
  account?: Json;
  /**
   * Milliseconds when the owner last ANSWERED the plan question, set by the statement's writer (model-control
   * `entry.ts`). It changes only when the owner answers that question anew — not when the entry is re-signed for an
   * unrelated reason such as choosing a model, which copies the old value. {@link reSignedAfter} compares this, so a
   * model choice cannot be read as a fresh yes to the plan and silently lift a paid-use pause (LN-39).
   */
  at?: Json;
}

/** The account id a billing statement must name to count for this login, read from the signed entry (LN-34). */
const names = (billing: SignedBilling, profile: string): boolean => billing.account === profile;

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
 * Who was signed in last: digests under the key of this installation, as nothing but a comparison needs them (OWN-9), and
 * the address as the owner is shown it.
 */
export interface LastAccount extends SdkAccount {
  shown?: string;
}

/** An account as {@link rememberAccount} keeps it, to compare one with the other. */
export function digested(r: Reader, { email, organization }: SdkAccount): SdkAccount {
  const digest = (service: string, principal: string): string => identityKey(r, { service, principal });
  return {
    ...(email === undefined ? {} : { email: digest('plan.email', email) }),
    ...(organization === undefined ? {} : { organization: digest('plan.organization', organization) }),
  };
}

/**
 * Two account blocks name different logins when a field present on BOTH differs (LN-4). Identity is the owner's email
 * and organization together, since the published account carries no stable id. A field blank on either side is not read
 * as a change, so the vendor omitting one does not look like a swap.
 */
export function accountDiffers(a: SdkAccount, b: SdkAccount): boolean {
  const differs = (x: string | undefined, y: string | undefined): boolean =>
    x !== undefined && y !== undefined && x !== y;
  return differs(a.email, b.email) || differs(a.organization, b.organization);
}
/** Whether this is somebody else than who was signed in last, as far as both are known. */
export function isOtherAccount(r: Reader, profile: string, account: SdkAccount): boolean {
  const last = lastAccount(r, profile);
  return last !== null && accountDiffers(last, digested(r, account));
}

/**
 * Remember the identity (owner email and organization) the lane's child reported for this account at open. Each run
 * uses a fresh runtime object, so the in-memory comparison catches a swap only within one run; keeping the last identity
 * in `meta` lets a new run compare against the one the run before it saw, so a login swapped between runs still lapses
 * the plan-only billing (LN-4). A blank field is kept as absent, or as it stands in `before`.
 */
export function rememberAccount(
  t: Tx,
  profile: string,
  account: SdkAccount,
  now: number,
  before: LastAccount | null = null,
): void {
  const identity: LastAccount = {
    ...before,
    ...digested(t, account),
    ...(account.email === undefined ? {} : { shown: maskedAddress(account.email) }),
  };
  t.prepare(
    'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run([accountKey(profile), JSON.stringify(identity), now]);
}

/**
 * Erase the `meta` this lane kept for a plan login: the last signed-in identity (owner email and organization) and any
 * paid-use lapse time. Called when the account is removed, so the identity does not linger in the database after the
 * login it belonged to is gone (LN-34, "take the account's e-mail and organization away with the account").
 */
export function forgetAccount(t: Tx, profile: string): void {
  t.prepare('DELETE FROM meta WHERE key IN (?, ?)').run([accountKey(profile), lapseKey(profile)]);
  forgetKnown(t, profile);
}

/**
 * The owner has signed out, and the account stays. What was signed of its bill was said of the login that is gone, and
 * whoever signs in next can be another one with another bill: so its identity is forgotten, and a plan-only statement has
 * to be signed anew. A pause that stands already stays, also when there was no login (`had`) to end.
 */
export function loginEnded(t: Tx, profile: string, { had, now }: { had: boolean; now: number }): void {
  t.prepare('DELETE FROM meta WHERE key = ?').run([accountKey(profile)]);
  forgetKnown(t, profile);
  if (had) lapseBilling(t, profile, now);
}

/** The last signed-in identity this account's lane saw, across runs, or null if none was ever recorded (LN-4). */
export function lastAccount(r: Reader, profile: string): LastAccount | null {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([accountKey(profile)]);
  if (row === undefined) return null;
  return JSON.parse(String(row['value'])) as LastAccount;
}

/** Whether somebody is signed in at a plan of this program. An account whose login ended, or never began, orders nothing. */
export const hasPlanAt = (r: Reader, runtime: PlanRuntime): boolean =>
  r
    .prepare(
      `SELECT id FROM accounts WHERE kind = 'provider' AND state <> 'removing'
         AND json_extract(config, '$.provider.runtime') = ?`,
    )
    .all([runtime])
    .some((x) => lastAccount(r, String(x['id'])) !== null);

/** The time paid use last lapsed this account's plan-only billing, or null if it never has. */
function lapsedAt(r: Reader, profile: string): number | null {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([lapseKey(profile)]);
  return row === undefined ? null : (JSON.parse(String(row['value'])) as number);
}

/** An entry of the policy stands under `<space>/<provider>`. */
const isOf = (key: string, provider: string): boolean => key.endsWith(`/${provider}`);

/**
 * Whether the owner answered the plan question anew — a plan-only statement that names this account — strictly after
 * `after`, in whichever space. Only a statement naming this account counts, so re-signing one login does not quietly free
 * another (LN-34). Read through `itemsInForce`, the one sanctioned reader of the policy table, so the statement's
 * signature is checked and no code outside `signed-items.ts` queries the policy table directly.
 *
 * The time compared is the statement's own `billing.at` — when the owner last answered the plan question — not the
 * entry's signing time (`e.since`). Choosing a model re-signs the whole entry (a newer `since`) but copies the old
 * `billing` object, so `since` moves while `at` does not: comparing `at` means a model choice is never taken for a fresh
 * yes to the plan, and so cannot silently lift a paid-use pause and let the plan spend real dollars (LN-39). A statement
 * with no numeric `at` is refused, not fallen back to `since`: without its own `at` a model choice that copied the old
 * billing could not be told from a real new yes, so after a lapse or a restore it would lift the pause by accident. Our
 * own writer always sets `at`; only crafted text could omit it, and such a statement never counts as a fresh answer
 * (LN-41, point a).
 */
function reSignedAfter(r: Reader, provider: string, profile: string, after: number): boolean {
  return itemsInForce(r, 'provider_entry').some((e) => {
    if (e.trust !== 'in_force' || !isOf(e.key, provider)) return false;
    const billing = (e.value as { billing?: SignedBilling } | null)?.billing;
    if (billing?.plan !== true || billing.overage !== false || !names(billing, profile)) return false;
    if (typeof billing.at !== 'number') return false;
    return billing.at > after;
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
      // What a login bills is the same in every space, and the owner may allow it for another space than the one its row
      // stands in. What tells two logins of one vendor apart is the account the statement names: one signed for another
      // login must never make this one look plan-safe, or a login the owner never cleared could cost money (LN-34).
      const billings = itemsInForce(r, 'provider_entry')
        .filter((e) => isOf(e.key, provider) && e.trust === 'in_force')
        .map((e) => (e.value as { billing?: SignedBilling } | null)?.billing)
        .filter((b): b is SignedBilling => b !== undefined && b !== null);
      const overageEnabled = billings.some((b) => b.overage === true && names(b, profile));
      // Plan-safe only on a full statement that NAMES this account: plan on, overage explicitly off, and no entry for
      // this account turning overage on (LN-34).
      const planOnly =
        billings.some((b) => b.plan === true && b.overage === false && names(b, profile)) && !overageEnabled;
      if (!planOnly) return { planOnly: false, overageEnabled };
      // The plan-only answer must stand AFTER the later of two moments, or it is not plan-safe:
      //  - a frame that reported paid use lapsed this account's plan-only billing (LN-23): the pause stands until the
      //    owner signs a plan-only statement anew — no timer clears it — so an unchanged old statement does not quietly
      //    let the plan run again. Survives a restart: the lapse time is kept in `meta`.
      //  - a restore or a way-back (rollback) brought an older database back into force (L86): its statement, and any
      //    lapse note, are as old as the state restored, so a newer "paid use ended" note is forgotten. Requiring a
      //    fresh answer after the restore means one message cannot cost money on a stale plan-only yes. The restore
      //    transaction writes its time into THIS database (`restored_from`), so a way-back to an older state cannot
      //    erase it — the note outlives the way-back it records (LN-39).
      // Both are times the owner must have answered the plan question after; the later one governs.
      const mustAnswerAfter = Math.max(lapsedAt(r, profile) ?? 0, restoredAt(r));
      if (mustAnswerAfter > 0 && !reSignedAfter(r, provider, profile, mustAnswerAfter))
        return { planOnly: false, overageEnabled };
      return { planOnly: true, overageEnabled };
    });
}
