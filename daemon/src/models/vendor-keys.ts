import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { Tx } from '../store/index.ts';
import type { FoundModel } from './listing.ts';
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
  list: (p: EndpointProfile, key: string) => Promise<FoundModel[]>;
  /** These sign-ins have a new key. `found`: the list that it opened, or null when nobody has tried it. */
  renewed: (t: Tx, profiles: string[], found: FoundModel[] | null) => void;
}): KeptSecret {
  /** The lists that the keys of now have opened. The state of a sign-in follows from nothing less. */
  const taken = new Map<string, FoundModel[]>();
  return {
    /**
     * A good key gives way only to one that works. One that the vendor refuses is never kept, also not the first of a
     * sign-in that waits for it. When it cannot be tried, such a first one is kept all the same, as a vendor shows it
     * only once.
     */
    async tried(name, value) {
      const used = o.profiles
        .read()
        .profiles.find((p) => p.kind === 'endpoint' && p.auth === 'api_key' && p.keyName === name);
      taken.delete(name);
      if (used?.kind !== 'endpoint') return;
      try {
        taken.set(name, await o.list(used, value));
      } catch (e) {
        const isRefused = e instanceof XinuError && e.code === 'provider_auth';
        if (used.signInLost) {
          if (isRefused) throw new XinuError('provider_auth', 'the vendor does not take this key');
          return;
        }
        if (isRefused)
          throw new XinuError('provider_auth', 'the vendor does not take this key, so the one before stays');
        throw new XinuError('provider_error', 'the key could not be tried, so the one before stays');
      }
    },
    kept(t, name) {
      const found = taken.get(name) ?? null;
      taken.delete(name);
      const renewed = t
        .prepare(
          // One that nobody has tried says nothing yet. The next look at the list of models does (`noteKey`). A sign-in
          // that names no key has one of its own (`Profiles`).
          `UPDATE accounts SET state = iif(?, 'ok', state), rev = rev + 1, binding = binding + 1
           WHERE kind = 'provider' AND state <> 'removing' AND coalesce(json_extract(config, '$.provider.keyName'),
             'provider.' || json_extract(config, '$.provider.slug') || '.' || id) = ?
           RETURNING id`,
        )
        .all([found === null ? 0 : 1, name]);
      if (renewed.length > 0)
        return o.renewed(
          t,
          renewed.map((x) => String(x['id'])),
          found,
        );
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
