import type { BotRecord, FeatureChange, FeatureState, FeaturesAnswer } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule, Host } from '../host.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { ALL } from '../update/taken.ts';
import { FEATURES, isFeature } from './list.ts';
import { stateOf, turn } from './switches.ts';

const all = Object.keys(FEATURES).filter(isFeature);

/**
 * The switches of the parts that are on trial. A device of the owner turns them, and nothing else does (L95). While this
 * part is missing all of them are off (R-665).
 */
export function featuresModule(): DaemonModule {
  let host: Host;
  const botsIn = (r: Reader): BotRecord[] => host.port('botList').list(r);
  return {
    name: 'features',
    core: false,
    requires: ['botList', 'audit'],
    wire(h) {
      host = h;
      h.extend('updates', (u) =>
        u.onAgain('features', (ids) =>
          Promise.try(() =>
            h.store.tx((t) => {
              offAgain(t, h, ids);
            }),
          ),
        ),
      );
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
          if (bot !== undefined && !bots.some((b) => b.slug === bot))
            throw new XinuError('not_found', 'there is no such bot');
          const change = { id, on, ...(bot === undefined ? {} : { bot }) };
          turn(t, { ...change, deviceId, now: h.clock.now() });
          h.port('audit').append(t, { kind: 'policy', body: { feature: id, ...change, deviceId } });
          return { status: 200, response: stateOf(t, id, bots) };
        },
      });
    },
  };
}

/** The owner had switched these off in the data that a way back has put aside. This build may not know all of them. */
function offAgain(t: Tx, h: Host, ids: readonly string[]): void {
  const those = ids.includes(ALL) ? all : ids;
  // A word about all bots ends what was said of single ones, so it comes first.
  for (const name of those.toSorted()) {
    const [id = '', bot] = name.split('/');
    if (!isFeature(id)) continue;
    const change = { id, on: false, ...(bot === undefined ? {} : { bot }) };
    turn(t, { ...change, now: h.clock.now() });
    h.port('audit').append(t, { kind: 'policy', body: { feature: id, ...change, why: 'way_back' } });
  }
}
