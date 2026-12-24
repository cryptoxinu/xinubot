import { RELEASED } from '../models/adapters/index.ts';
import { Profiles } from '../models/profiles.ts';
import type { ModelControl } from '../models/types.ts';
import type { Store } from '../store/index.ts';
import type { CurrentModel } from './providers/model.ts';

/** The model that answered last in this run: the one that asks for the search. */
export function currentModel(
  store: () => Store,
  control: () => Pick<ModelControl, 'models'> | null,
): (runId: string) => CurrentModel | null {
  const profiles = new Profiles(store, RELEASED);
  return (runId) => {
    const used = store().readTx((r) =>
      r
        .prepare(
          `SELECT u.provider, u.model, u.profile FROM usage u JOIN steps s ON s.id = u.step_id
           WHERE u.run_id = ? AND s.kind = 'model' ORDER BY s.n DESC, u.created_at DESC LIMIT 1`,
        )
        .get([runId]),
    );
    if (used === undefined) return null;
    const { provider, model } = { provider: String(used['provider']), model: String(used['model']) };
    const profile = used['profile'] === null ? {} : { profile: String(used['profile']) };
    const at = profiles.find({ provider, model, ...profile });
    // Only an endpoint the daemon calls itself can carry out a native search; a plan_login is answered by the vendor's
    // own program and has no wire, address or key here (L39/L40 made Profile a union keyed by kind).
    if (at === null || at.kind !== 'endpoint' || at.auth !== 'api_key') return null;
    const known = control()
      ?.models(at.profile)
      .find((m) => m.model === model);
    return {
      ...{ provider, model, wire: at.wire, baseUrl: at.baseUrl, keyName: at.keyName },
      searches: known?.capabilities.includes('native_search') === true,
    };
  };
}
