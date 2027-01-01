import { XinuError } from '../../errors.ts';
import type { NoticeAct } from '../../gateway/ports.ts';
import type { Host } from '../../host.ts';
import { registerFacts } from '../../policy/index.ts';
import { isHeard, isVersionHeard } from '../../systems/audience.ts';
import { findSystem, findVersion } from '../../systems/rows.ts';
import type { By } from '../../systems/systems.ts';
import { registerLinks } from '../../web/address-record.ts';
import { SYSTEM_TOOL, type SystemToolParts, systemTool } from './index.ts';
import { behind, didOf } from './notices.ts';

export { KEEP, MADE, rememberOffer } from './notices.ts';

const noButton = (): XinuError => new XinuError('unsupported', 'this notice has no such button');

/** In `wire`: the tool, and what the buttons of its notices do. */
export function wireSystemTool(
  h: Host,
  o: Pick<SystemToolParts, 'systems' | 'runner' | 'start' | 'views' | 'gather'>,
): { onKeep: NoticeAct; onUndo: NoticeAct; onGoOn: NoticeAct } {
  const { systems } = o;
  const p: SystemToolParts = {
    ...{ ...o, labels: () => h.port('labels'), policy: () => h.port('policy') },
    ...{ addresses: () => h.optional('addressRecord'), robots: () => h.optional('robots') },
    fetchPage: () => h.optional('fetchPage'),
    ...{ trackers: () => h.optional('trackers'), packages: () => h.optional('packageFetcher') },
  };
  h.extend('toolRegistry', (r) => r.register(systemTool(p)));
  registerFacts(SYSTEM_TOOL, '*', []);
  registerLinks(SYSTEM_TOOL, () => [], { opens: false });
  return {
    onKeep(t, card, action, c) {
      if (action !== 'other') throw noButton();
      const id = behind(t, card.id);
      const v = id === null ? null : findVersion(t, id, id.kept);
      const s = v === null ? null : findSystem(t, v);
      const there = { device: c.deviceId };
      // A private talk may have made it its own since, and nobody else is told so.
      if (v === null || !isVersionHeard(t, there, v) || (s !== null && !isHeard(t, there, s)))
        throw new XinuError('conflict', 'this draft is not kept any more: ask for it once more', {
          reason: 'too_late',
        });
      const right = systems.rightOf(t, v);
      if (right === null)
        throw new XinuError('conflict', 'this needs your signature now: ask your bot to put it in force', {
          reason: 'needs_signature',
        });
      systems.install(t, v, right, { by: 'owner', deviceId: c.deviceId });
      return 'final';
    },
    onGoOn(t, card, action, c) {
      if (action !== 'other') throw noButton();
      const id = behind(t, card.id);
      const s = id === null ? null : findSystem(t, id);
      if (id === null || s === null || !isHeard(t, { device: c.deviceId }, s))
        throw new XinuError('conflict', 'this system is not there any more', { reason: 'too_late' });
      systems.goOn(t, id, id.kept, { by: 'owner', deviceId: c.deviceId });
      return 'final';
    },
    onUndo(t, card, action, c) {
      if (action !== 'undo') throw noButton();
      const id = behind(t, card.id);
      if (id === null) throw new XinuError('conflict', 'this is too old to be taken back');
      const { did, digest } = didOf(id.kept);
      const s = systems.read(t, id);
      const by: By = { by: 'owner', deviceId: c.deviceId };
      const isPausedStill = did !== 'paused' || s.state === 'paused';
      if (s.digest !== digest || !isPausedStill || !isHeard(t, { device: c.deviceId }, s))
        throw new XinuError('conflict', 'it has changed since, so this cannot be taken back', {
          reason: 'changed_since',
        });
      if (did === 'removed') systems.restore(t, s, by);
      else if (did === 'paused') systems.resume(t, s, by);
      else if (did === 'rolled_back' || s.previousDigest !== null) systems.rollBack(t, s, by);
      else systems.remove(t, s, by);
    },
  };
}
