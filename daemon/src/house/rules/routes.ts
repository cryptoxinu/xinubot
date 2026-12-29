import type { Done, HousePresenceRequest, HouseRulePatch, HouseRuleTry } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { RuleMaker } from './maker.ts';
import { readPhones, writePresence } from './presence.ts';
import type { Starts } from './triggers.ts';

const DONE: { status: number; response: Done } = { status: 200, response: { ok: true } };
const idOf = ({ params }: RouteInput) => ({ bot: params['bot'] ?? '', slug: params['slug'] ?? '' });

/** What the app says of the phone it is on, and the pills and the button on the card of a rule. */
export function mountRules(o: { maker: RuleMaker; starts: Starts; clock: Clock }): void {
  mount<RouteInput<HousePresenceRequest>, Done>('POST /house/presence', {
    handle(t, { body: { state, at } }, c) {
      if (c.kind !== 'phone') throw new XinuError('invalid_argument', 'only a phone says who is home');
      const now = o.clock.now();
      const before = readPhones(t, now);
      const row = writePresence(t, { device: c.deviceId, state, at: Math.min(at, now) }, now);
      if (row !== null) o.starts.presence(t, row, before);
      return DONE;
    },
  });
  mount<RouteInput<HouseRulePatch>, Done>('PATCH /house/rules/{bot}/{slug}', {
    handle(t, q, c) {
      o.maker.patch(t, idOf(q), q.body, { deviceId: c.deviceId, version: q.body.version });
      return DONE;
    },
  });
  mount<RouteInput<HouseRuleTry>, Done>('POST /house/rules/{bot}/{slug}/try', {
    handle(t, q, c) {
      o.maker.tries(t, idOf(q), { deviceId: c.deviceId, version: q.body.version });
      return DONE;
    },
  });
}
