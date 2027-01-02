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
  /** What the owner set the model up for, in its space. */
  role?: 'primary' | 'writing' | 'background';
  /** Personal without it. */
  space?: string;
  /** The owner's yes for every model of it, up to so many dollars for a million tokens of output. */
  everyModel?: number;
  /** Its limits and prices are those that the vendor publishes, and none is written here. */
  published?: boolean;
  /** On the computer of another person: they have said that the account is theirs, and who pays. */
  payer?: 'self' | 'operator';
  /** A second model of the same sign-in, for the role `background`. */
  background?: string;
  writing?: string;
  /** More models of it, which nobody has allowed and which have no price yet. */
  others?: string[];
}
export const accountId = (id: string): string => `acc_${id.padStart(26, '0')}`;

/**
 * A sign-in at a provider as the owner has set it up: the account, the signed entry of its space, and the prices.
 * `by`: the account is there already, and the owner signs in and signs again with this key. `at`: when they sign, now
 * without it. The entry that was signed first names the model that answers first.
 */
export function putSignIn(
  tx: Tx,
  o: SignIn & { store: () => Store; clock: Clock; by?: Signer; at?: number },
): string {
  const account = accountId(o.id);
  const { slug, wire, baseUrl, keyName, allowance, clock, space = 'personal' } = o;
  const models = [
    { model: o.model, ...(o.role === undefined ? {} : { role: o.role }) },
    ...(o.writing === undefined ? [] : [{ model: o.writing, role: 'writing' }]),
    ...(o.background === undefined ? [] : [{ model: o.background, role: 'background' }]),
  ];
  const provider = {
    ...{ slug, wire, baseUrl, keyName },
    ...(allowance === undefined ? {} : { allowance }),
    models:
      o.published === true
        ? []
        : [...models.map(({ model }) => model), ...(o.others ?? [])].map((id) => ({
            ...{ id, contextTokens: 200_000, maxOutputTokens: 16_000 },
            ...{ capabilities: o.capabilities ?? ['cache'], efforts: [] },
          })),
  };
  tx.prepare(
    `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
     VALUES (?, ?, 'provider', ?, 'ok', 0, 1, 1, 1, ?, 0)
     ON CONFLICT (id) DO UPDATE SET state = 'ok', config = excluded.config`,
  ).run([account, space, o.label, JSON.stringify({ provider })]);
  const others = tx
    .prepare(
      `SELECT id FROM accounts WHERE kind = 'provider' AND space = ?
         AND json_extract(config, '$.provider.slug') = ?`,
    )
    .all([space, slug]);
  const value = {
    ...{ slug, kind: 'model', dataClasses: ['public', space], trains: 'no' },
    models,
    profiles: Object.fromEntries(others.map((x) => [String(x['id']), true])),
    ...(o.payer === undefined
      ? {}
      : { paidBy: { [account]: { by: o.payer, account: null, at: clock.now() } } }),
    ...(o.everyModel === undefined
      ? {}
      : { everyModel: { [account]: { at: baseUrl, outputUpTo: o.everyModel } } }),
  };
  signed(tx, { kind: 'provider_entry', key: `${space}/${slug}`, value, at: o.at ?? clock.now() }, o.by);
  if (o.by !== undefined) return account;
  for (const { model } of o.published === true ? [] : models)
    new PriceBook(o.store, clock).put(tx, {
      ...NO_PRICE,
      ...{ provider: slug, model, source: 'owner', validFrom: 0 },
      ...{ input: 1_000_000, cached: 100_000, write: 1_000_000, output: 5_000_000 },
    });
  return account;
}
