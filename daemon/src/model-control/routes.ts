import type {
  EveryoneApplyRequest,
  EveryonePreviewRequest,
  EveryoneUndoRequest,
  Json,
  ModelChoiceQuery,
  ModelChoiceRequest,
} from '@xinu/proto';
import type { Roster } from '../bots/roster.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { ModelControl, ModelRef, Prices } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import { sameModel } from '../runtime/context.ts';
import { extraDay } from '../runtime/extra-day.ts';
import type { Changes } from './changes.ts';
import { type Checks, messageAt, placeOf, policyAt, threadAt } from './check.ts';
import { optionsFor } from './options.ts';
import type { Places } from './places.ts';
import type { Resolver } from './resolver.ts';
import type { SignIns } from './sign-ins.ts';
import { type Place, ROLES, SCOPES, type Scope, type Where } from './types.ts';
import { useView } from './usage.ts';

export interface RouteParts {
  clock: Clock;
  control: () => ModelControl;
  roster: () => Roster | null;
  places: Places;
  resolver: Resolver;
  changes: Changes;
  signIns: SignIns;
  prices: () => Prices | null;
}

export const ok = (response: object): { status: number; response: Json } => ({
  status: 200,
  response: response as Json,
});
export const HOME_SPACE = 'personal';

/** Where the choice at this place would count. */
export function whereOf(r: Reader, roster: Roster | null, { scope, id }: Place, space?: string): Where {
  const threadId = scope === 'thread' ? id : scope === 'message' ? messageAt(r, id)?.threadId : undefined;
  const thread = threadId === undefined ? null : threadAt(r, threadId);
  if (threadId !== undefined && thread !== null)
    return { threadId, ...thread, ...(scope === 'message' ? { messageId: id } : {}) };
  if (scope === 'message') return { space: space ?? HOME_SPACE, messageId: id };
  if (scope === 'bot')
    return { bot: id, space: space ?? roster?.find(r, id)?.rights.spaces[0] ?? HOME_SPACE };
  return { space: scope === 'space' ? id : (space ?? HOME_SPACE) };
}

/** What the screens and cards of the Models surface read and change. */
export function mountRoutes(p: RouteParts): void {
  const checks: Checks = { control: p.control, roster: p.roster };
  /** A place that is not there for lack of a part is not offered. */
  const scopes = (): readonly Scope[] =>
    p.roster() === null ? SCOPES.filter((s) => s !== 'bot' && s !== 'space') : SCOPES;

  /** The model for writing, for a bot that talks with a lesser one, and what a day of its talks would cost more. */
  function strongerFor(
    r: Reader,
    { scope, id }: Place,
    where: Where,
  ): (ModelRef & { extraDayMicro: number }) | null {
    const prices = p.prices();
    if (scope !== 'bot' || prices === null) return null;
    const [primary, writing] = (['talk', 'write_out'] as const).map((role) => {
      const { chosen, chain } = p.resolver.resolve(r, role, where);
      return chosen[0] ?? chain[0];
    });
    if (primary === undefined || writing === undefined || sameModel(primary, writing)) return null;
    try {
      const extraDayMicro = extraDay(r, { clock: p.clock, prices }, { bot: id }, { primary, writing });
      return { ...writing, extraDayMicro };
    } catch (e) {
      // Nothing may ask a model without a price, so it is not offered either.
      if (e instanceof XinuError) return null;
      throw e;
    }
  }

  mount<RouteInput<unknown, ModelChoiceQuery>, Json>('GET /models/choice', {
    handle(t, { query: q }, c) {
      const place = placeOf(t, checks, q, c.deviceId);
      const where = whereOf(t, p.roster(), place, q.space);
      const stored = p.places.read(t, place);
      const current = stored === 'writing' ? null : stored;
      const policy = policyAt(t, where);
      const models = optionsFor(t, { clock: p.clock, control: p.control() }, q.role, policy);
      const resolved = p.resolver.resolve(t, q.role, where, { policy });
      const stronger = q.role === 'talk' ? strongerFor(t, place, where) : null;
      const can = { scopes: scopes(), roles: ROLES, models };
      return ok({ current, resolved, can, ...(stronger === null ? {} : { stronger }) });
    },
  });

  mount<RouteInput<ModelChoiceRequest>, Json>('POST /models/choice', {
    handle(t, { body: q }, c) {
      const place = placeOf(t, checks, q, c.deviceId);
      if (!scopes().includes(place.scope))
        throw new XinuError('unsupported', `nothing keeps a choice for a ${place.scope} now`);
      if (place.scope === 'everyone')
        throw new XinuError(
          'invalid_argument',
          'a change for everyone is shown first: POST /models/everyone/preview, then /models/everyone/apply',
          { field: 'scope' },
        );
      const threadId = place.scope === 'thread' ? { threadId: place.id } : {};
      const made = p.changes.set(t, place, q.choice ?? null, { deviceId: c.deviceId, ...threadId });
      // One for a space holds only when it is signed, so until then the answer says what still counts.
      const choice = p.places.read(t, place);
      return ok({ choice: choice === 'writing' ? null : choice, ...made });
    },
  });

  mount<RouteInput<EveryonePreviewRequest>, Json>('POST /models/everyone/preview', {
    handle: (t, { body: { role, choice = null, keepPerBot } }) =>
      ok(p.changes.preview(t, { role, choice, keepPerBot })),
  });
  mount<RouteInput<EveryoneApplyRequest>, Json>('POST /models/everyone/apply', {
    handle: (t, { body: { id, digest } }, c) => ok(p.changes.apply(t, id, digest, c.deviceId)),
  });
  mount<RouteInput<EveryoneUndoRequest>, Json>('POST /models/everyone/undo', {
    handle: (t, { body: { id } }, c) => ok(p.changes.undo(t, id, c.deviceId)),
  });

  mount<RouteInput, Json>('GET /models/usage', {
    async prepare() {
      await p.control().refreshProxyUsage?.();
    },
    handle(t, _, c) {
      const bots =
        p
          .roster()
          ?.all(t)
          .map((b) => b.slug) ?? [];
      const control = p.control();
      const accounts = control.profiles().some((x) => x.claudeProxy === true)
        ? { accounts: p.signIns.uses(t, c.deviceId) }
        : {};
      return ok(useView(t, { clock: p.clock, control, bots, deviceId: c.deviceId, ...accounts }));
    },
  });
}
