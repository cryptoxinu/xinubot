import type { FeatureChange, FeatureState, FeaturesAnswer } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule, Host } from '../host.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { wasInRescue } from '../update/rescue.ts';
import { FEATURES, isFeature } from './list.ts';
import { stateOf, turn } from './switches.ts';

const all = Object.keys(FEATURES).filter(isFeature);

/** The switches of the parts that are on trial. A device of the owner turns them, and nothing else does (L95). */
export function featuresModule(o: { root: string }): DaemonModule {
  let host: Host;
  const botsIn = (r: Reader): string[] =>
    host
      .port('roster')
      .all(r)
      .map((b) => b.slug);
  return {
    name: 'features',
    core: true,
    requires: ['roster', 'audit'],
    wire(h) {
      host = h;
      mount<RouteInput, FeaturesAnswer>('GET /features', {
        handle: (t) => ({
          status: 200,
          response: { features: all.map((id) => stateOf(t, id, botsIn(t))) },
        }),
      });
      mount<RouteInput<FeatureChange>, FeatureState>('POST /features/{id}', {
        handle(t, { params, body: { on, bot } }, { deviceId }) {
          const id = params['id'] ?? '';
          const bots = botsIn(t);
          if (!isFeature(id)) throw new XinuError('not_found', 'nothing on trial is called so');
          if (bot !== undefined && !bots.includes(bot))
            throw new XinuError('not_found', 'there is no such bot');
          const change = { id, on, ...(bot === undefined ? {} : { bot }) };
          turn(t, { ...change, deviceId, now: h.clock.now() });
          h.port('audit').append(t, { kind: 'policy', body: { feature: id, ...change, deviceId } });
          return { status: 200, response: stateOf(t, id, bots) };
        },
      });
    },
    /** Before anything works: what is new may be what Xinu Bot fell over. */
    reconcile(h) {
      if (wasInRescue(o.root)) h.store.tx((t) => offAfterRescue(t, h, botsIn(t)));
      return Promise.resolve();
    },
  };
}

/** A start that is cut off comes here again, and says it once. */
function offAfterRescue(t: Tx, h: Host, bots: readonly string[]): void {
  const those = all.map((id) => stateOf(t, id, bots)).filter((s) => s.on || s.bots.some((b) => b.on));
  if (those.length === 0) return;
  const now = h.clock.now();
  for (const id of all) if (those.some((s) => s.id === id)) turn(t, { id, on: false, now });
  h.port('audit').append(t, {
    ...{ kind: 'policy', body: { features: those.map((s) => s.id), on: false, why: 'rescue' } },
  });
  const names = those.map((s) => s.name).join(', ');
  putNotice(t, {
    code: 'trial_parts_off',
    text: `Xinu Bot did not come up before, so what is still on trial is off now: ${names}. Nothing in it was lost. You can switch it on again on the page Updates.`,
  });
}
