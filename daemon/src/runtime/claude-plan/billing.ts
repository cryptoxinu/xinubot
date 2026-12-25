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
import type { Store } from '../../store/index.ts';
import type { BillingStatus } from './admission.ts';

/** A signed `billing` statement on a provider entry: the login draws on the plan, and whether paid overage is on. */
interface SignedBilling {
  plan?: Json;
  overage?: Json;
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
      return { planOnly: true, overageEnabled };
    });
}
