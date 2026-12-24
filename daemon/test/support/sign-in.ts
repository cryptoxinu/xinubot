import type { Capability, Wire } from '../../src/models/types.ts';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import type { Clock } from '../../src/ports.ts';
import type { Store, Tx } from '../../src/store/index.ts';
import { signed } from './engine-start.ts';
import type { Signer } from './signer.ts';

export interface SignIn {
  /** The last characters of its id. */
  id: string;
  label: string;
  slug: string;
  wire: Wire;
  baseUrl: string;
  keyName: string;
  allowance?: string;
  model: string;
  capabilities?: Capability[];
  /** What the owner set the model up for, in the space Personal. */
  role?: 'primary' | 'writing' | 'background';
}
export const accountId = (id: string): string => `acc_${id.padStart(26, '0')}`;

/**
 * A sign-in at a provider as the owner has set it up: the account, the signed entry of Personal, and a price. `by`: the
 * account is there already, and the owner signs in and signs again with this key.
 */
export function putSignIn(tx: Tx, o: SignIn & { store: () => Store; clock: Clock; by?: Signer }): string {
  const account = accountId(o.id);
  const { slug, wire, baseUrl, keyName, model, allowance, clock } = o;
  const provider = {
    ...{ slug, wire, baseUrl, keyName },
    ...(allowance === undefined ? {} : { allowance }),
    models: [
      {
        ...{ id: model, contextTokens: 200_000, maxOutputTokens: 16_000 },
        ...{ capabilities: o.capabilities ?? ['cache'], efforts: [] },
      },
    ],
  };
  tx.prepare(
    `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
     VALUES (?, 'personal', 'provider', ?, 'ok', 0, 1, 1, 1, ?, 0)
     ON CONFLICT (id) DO UPDATE SET state = 'ok', config = excluded.config`,
  ).run([account, o.label, JSON.stringify({ provider })]);
  const others = tx
    .prepare(
      "SELECT id FROM accounts WHERE kind = 'provider' AND json_extract(config, '$.provider.slug') = ?",
    )
    .all([slug]);
  const value = {
    ...{ slug, kind: 'model', dataClasses: ['public', 'personal'], trains: 'no' },
    models: [{ model, ...(o.role === undefined ? {} : { role: o.role }) }],
    profiles: Object.fromEntries(others.map((x) => [String(x['id']), true])),
  };
  signed(tx, { kind: 'provider_entry', key: `personal/${slug}`, value, at: clock.now() }, o.by);
  if (o.by !== undefined) return account;
  new PriceBook(o.store, clock).put(tx, {
    ...NO_PRICE,
    ...{ provider: slug, model, source: 'owner', validFrom: 0 },
    ...{ input: 1_000_000, cached: 100_000, write: 1_000_000, output: 5_000_000 },
  });
  return account;
}
