import type { Store } from '../store/index.ts';
import type { ContextPolicy, ModelRef } from './types.ts';

interface Entry {
  dataClasses: unknown;
  kind: unknown;
  trains: unknown;
  signed: boolean;
}

function readEntries(store: Store): Map<string, Entry> {
  const rows = store.readTx((r) =>
    r
      .prepare(
        `SELECT key, value, signature, confirmed_by FROM policy_items
         WHERE kind = 'provider_entry' AND state = 'in_force' ORDER BY created_at, id`,
      )
      .all(),
  );
  return new Map(
    rows.map((r) => {
      const v = JSON.parse(String(r['value'])) as Partial<Entry> | null;
      const signed = r['signature'] !== null && r['confirmed_by'] !== null;
      return [
        String(r['key']),
        { dataClasses: v?.dataClasses, kind: v?.kind, trains: v?.trains, signed },
      ] as const;
    }),
  );
}

/**
 * Why a provider may not see this context, or null when it may. The entry of every space that contributed must be in
 * force and list the class; for a private context the owner must have signed that the provider does not train on it.
 */
function refusal(entries: Map<string, Entry>, provider: string, p: ContextPolicy): string | null {
  if (p.dataClass === 'restricted') return 'restricted data goes to no provider';
  if (p.spaces.length === 0) return 'the spaces of the context are not known';
  for (const space of p.spaces) {
    const e = entries.get(`${space}/${provider}`);
    if (e === undefined || e.kind !== 'model') return `${space} has no entry in force for ${provider}`;
    if (!Array.isArray(e.dataClasses) || !e.dataClasses.includes(p.dataClass))
      return `${space} does not allow ${p.dataClass} data at ${provider}`;
    if (p.private && !(e.trains === 'no' && e.signed))
      return `${space} has no signed statement that ${provider} does not train on private data`;
  }
  return null;
}

/** The one filter (R-114). It reads the policy each time, so a change counts from the next attempt. */
export class PolicyFilter {
  readonly #store: () => Store;

  constructor(store: () => Store) {
    this.#store = store;
  }

  allowed = (chain: ModelRef[], p: ContextPolicy): ModelRef[] => {
    const entries = readEntries(this.#store());
    return chain.filter((ref) => refusal(entries, ref.provider, p) === null);
  };

  reasons(chain: ModelRef[], p: ContextPolicy): string[] {
    const entries = readEntries(this.#store());
    return [...new Set(chain.map((ref) => refusal(entries, ref.provider, p)))].filter((r) => r !== null);
  }
}
