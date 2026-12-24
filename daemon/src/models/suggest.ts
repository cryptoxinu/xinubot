import type { JsonObject } from '@xinu/proto';
import type { PriceBook } from './prices.ts';
import type { ModelInfo } from './types.ts';

const ROLES = ['primary', 'writing', 'background'] as const;

/**
 * The provider entry that the owner may stage for one space (R-139). The dearest priced model writes, the cheapest works
 * in the background and the middle one talks; of two, the dearer talks. Models without a price are named only when there
 * is no other.
 */
export function suggestEntry(
  o: { provider: string; space: string; models: ModelInfo[]; profile: string },
  prices: PriceBook,
): { space: string; entry: JsonObject } {
  const cost = (m: ModelInfo): number => prices.current(m)?.output ?? 0;
  const priced = o.models.filter((m) => m.priced).sort((a, b) => cost(a) - cost(b));
  const role = {
    primary: priced[Math.floor(priced.length / 2)],
    writing: priced.at(-1),
    background: priced[0],
  };
  const models = ROLES.flatMap((r) => {
    const m = role[r];
    return m === undefined ? [] : [{ model: m.model, role: r }];
  });
  return {
    space: o.space,
    entry: {
      ...{ slug: o.provider, kind: 'model', trains: 'unknown' },
      dataClasses: ['public', o.space === 'work' ? 'work' : 'personal'],
      // The Personal space may use a new profile without being told.
      ...(o.space === 'personal' ? {} : { profiles: { [o.profile]: true } }),
      models: models.length > 0 ? models : o.models.map((m) => ({ model: m.model })),
    },
  };
}
