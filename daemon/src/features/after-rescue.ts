import type { BotRecord } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';
import { FEATURES, isFeature } from './list.ts';
import { stateOf, turn } from './switches.ts';

const all = Object.keys(FEATURES).filter(isFeature);

/**
 * Before anything works after a start that only said what is wrong: what is new may be what Xinu Bot fell over. A core
 * module does it, so that it is done also in a start without the switches. One that is cut off comes here again, and says
 * it once.
 */
export function offAfterRescue(t: Tx, h: Host, bots: readonly BotRecord[]): void {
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
    text: `Xinu Bot did not come up before, so what is still on trial is off now: ${names}. Nothing in it was lost. You can switch it on again on the page "Update".`,
  });
}
