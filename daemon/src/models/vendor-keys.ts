import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { Tx } from '../store/index.ts';
import { vendorName } from './names.ts';
import { type EndpointProfile, OWN_ADDRESS, type Profiles } from './profiles.ts';
import type { Wire } from './types.ts';

/** What a new secret means to those who use it. */
export interface KeptSecret {
  /** Asked before the secret is put away. It throws when this one must not take the place of the one before. */
  tried(name: string, value: string): Promise<void>;
  /** Told in the transaction of `POST /secrets/{name}`, after the secret itself was put away. */
  kept(t: Tx, name: string): void;
}

/**
 * The key of a vendor makes a sign-in at the vendor's own address, or a lost one whole again (rule 48 of L09, CHANGES
 * 485). A provider with another address needs more than a key, so nothing is made for it here. It opens no space: that
 * is a rule, which the owner signs.
 */
export function vendorKeys(o: {
  released: readonly Wire[];
  newId: ReturnType<typeof idMaker>;
  now: () => number;
  profiles: Profiles;
  /** Reads the list of models with this key and keeps nothing of it. */
  list: (p: EndpointProfile, key: string) => Promise<unknown>;
}): KeptSecret {
  return {
    /** A good key gives way only to one that works. The first one is kept untried, as a vendor shows it only once. */
    async tried(name, value) {
      const used = o.profiles
        .read()
        .profiles.find((p) => p.kind === 'endpoint' && p.auth === 'api_key' && p.keyName === name);
      if (used?.kind !== 'endpoint') return;
      try {
        await o.list(used, value);
      } catch (e) {
        if (e instanceof XinuError && e.code === 'provider_auth')
          throw new XinuError('provider_auth', 'the vendor does not take this key, so the one before stays');
        throw new XinuError('provider_error', 'the key could not be tried, so the one before stays');
      }
    },
    kept(t, name) {
      const renewed = t
        .prepare(
          `UPDATE accounts SET state = 'ok', rev = rev + 1, binding = binding + 1
           WHERE kind = 'provider' AND state <> 'removing' AND json_extract(config, '$.provider.keyName') = ?`,
        )
        .run([name]);
      if (renewed.changes > 0) return;
      const slug = name.startsWith('provider.') ? name.slice('provider.'.length) : '';
      const wire = o.released.find((w) => w === slug && OWN_ADDRESS[w] !== undefined);
      if (wire === undefined) return;
      const config = { provider: { slug, wire, auth: 'api_key', keyName: name } };
      t.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'provider', ?, 'ok', 0, 1, 1, 1, ?, ?)`,
      ).run([o.newId('acc'), vendorName(wire), JSON.stringify(config), o.now()]);
    },
  };
}
