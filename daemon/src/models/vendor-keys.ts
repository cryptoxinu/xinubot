import type { idMaker } from '../ids.ts';
import type { Tx } from '../store/index.ts';
import { OWN_ADDRESS } from './profiles.ts';
import type { Wire } from './types.ts';

/** Told in the transaction of `POST /secrets/{name}`, after the secret itself was put away. */
export interface KeptSecret {
  kept(t: Tx, name: string): void;
}

const LABELS: Partial<Record<Wire, string>> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google' };

/**
 * The key of a vendor makes a sign-in at the vendor's own address, or a lost one whole again (rule 48 of L09, CHANGES
 * 485). A provider with another address needs more than a key, so nothing is made for it here. It opens no space: that
 * is a rule, which the owner signs.
 */
export function vendorKeys(o: {
  released: readonly Wire[];
  newId: ReturnType<typeof idMaker>;
  now: () => number;
}): KeptSecret {
  return {
    kept(t, name) {
      const slug = name.startsWith('provider.') ? name.slice('provider.'.length) : '';
      const wire = o.released.find((w) => w === slug && OWN_ADDRESS[w] !== undefined);
      if (wire === undefined) return;
      const renewed = t
        .prepare(
          `UPDATE accounts SET state = 'ok', rev = rev + 1, binding = binding + 1
           WHERE kind = 'provider' AND state <> 'removing' AND json_extract(config, '$.provider.keyName') = ?`,
        )
        .run([name]);
      if (renewed.changes > 0) return;
      const config = { provider: { slug, wire, auth: 'api_key', keyName: name } };
      t.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'provider', ?, 'ok', 0, 1, 1, 1, ?, ?)`,
      ).run([o.newId('acc'), LABELS[wire] ?? slug, JSON.stringify(config), o.now()]);
    },
  };
}
