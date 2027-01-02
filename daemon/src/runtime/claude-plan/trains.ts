/**
 * Whether a profile's provider may train on what it is sent (R-114, audit N13). The owner's answer is a signed fact,
 * not a guess: it lives in the `provider_entry` items the space policy already reads (`models/policy-filter.ts`). This
 * reads that same signed value for the profile's provider, so a login the owner has signed as "does not train" is not
 * wrongly treated as if it might. Unknown only when nothing is signed.
 */
import type { Json } from '@xinu/proto';
import { givesTo } from '../../models/entry.ts';
import { itemsInForce } from '../../policy/signed-items.ts';
import type { Store } from '../../store/index.ts';

/** Reads the signed training stance of the provider behind a profile (account) id. */
export function signedTrains(store: () => Store): (profile: string) => 'no' | 'yes' | 'unknown' {
  return (profile) =>
    store().readTx((r) => {
      const row = r.prepare('SELECT config FROM accounts WHERE id = ?').get([profile]);
      const config = JSON.parse(String(row?.['config'] ?? '{}')) as { provider?: { slug?: unknown } };
      const provider = config.provider?.slug;
      if (typeof provider !== 'string') return 'unknown';
      const signed = itemsInForce(r, 'provider_entry').filter(
        // A space that may not use this sign-in has nothing to say of it.
        (e) =>
          e.key.endsWith(`/${provider}`) &&
          e.trust === 'in_force' &&
          givesTo(e.value, e.key.slice(0, -provider.length - 1), profile),
      );
      if (signed.length === 0) return 'unknown';
      // Conservative: if any signed entry does not say "no", the provider may train.
      if (signed.some((e) => (e.value as { trains?: Json } | null)?.trains !== 'no')) return 'yes';
      return 'no';
    });
}
