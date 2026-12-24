/**
 * The Models surface (L40, section 4). Thin handlers over this lane's store and resolver and L04's model control:
 *
 * - `GET /models/choice` reads the choice stored at a scope and the resolver's view of what would run and why.
 * - `POST /models/choice` sets or clears a scoped choice. Space-level defaults live in the `home/` repo (L11), not
 *   here, so a `space` scope is refused.
 * - `POST /models/everyone/{preview,apply,undo}` drive a change-for-everyone: preview lists which bots move, apply is
 *   one atomic write against the previewed revision, and undo replays the exact inverse writes the apply returned,
 *   once, guarded by the revision (L40-A7).
 * - `GET /models/usage` is the per-profile usage view (what is left, when it resets, provider cost today and month).
 *
 * Every write goes through `SelectionStore.apply`, so a stale revision answers `conflict` and nothing is half-written.
 */
import type { JsonObject } from '@xinu/proto';
import { settled } from '../engine/usage.ts';
import { dayOf, monthOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { BotList } from '../gateway/ports.ts';
import type { AllowedChain, ModelControl } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { type RouteInput, mount } from '../routes.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { NONE } from '../tools/labels.ts';
import { previewEveryone } from './everyone.ts';
import type { ResolveInput } from './resolver.ts';
import { StaleRevision, type SelectionStore, type SelectionWrite } from './store.ts';
import type { Resolved, Role, ScopeKind, Selection } from './types.ts';
import { usageView } from './usage-view.ts';

export interface RoutesDeps {
  /** The choices inside the transaction of the route. */
  store: (t: Tx) => SelectionStore;
  resolve: (a: ResolveInput) => Resolved;
  control: () => ModelControl;
  allowed: () => AllowedChain;
  bots: () => BotList | null;
  clock: Clock;
}

/** The scope ids the resolver should walk for a picker at one scope: that scope keyed by its id, plus everyone. */
const scopeIdsFor = (scope: ScopeKind, id: string | undefined): NonNullable<ResolveInput['scopeIds']> =>
  scope === 'everyone' || id === undefined ? {} : { [scope]: id };

/** A `conflict` for a stale revision; anything else is left to propagate. */
function asConflict(e: unknown): never {
  if (e instanceof StaleRevision) throw new XinuError('conflict', e.message);
  throw e;
}

export function mountRoutes(deps: RoutesDeps): void {
  const { store, resolve, control, clock } = deps;

  mount<RouteInput<unknown, { role: Role; scope: ScopeKind; id?: string; space?: string }>, JsonObject>(
    'GET /models/choice',
    {
      handle(t, { query: q }) {
        const key =
          q.scope === 'everyone'
            ? { kind: q.scope, role: q.role }
            : { kind: q.scope, id: q.id ?? '', role: q.role };
        const current = store(t).read(key);
        const resolved = resolve({
          role: q.role,
          scopeIds: scopeIdsFor(q.scope, q.id),
          policy: contextPolicy(NONE, q.space ?? ''),
        });
        return { status: 200, response: { current, resolved } as unknown as JsonObject };
      },
    },
  );

  mount<RouteInput<{ role: Role; scope: ScopeKind; id?: string; choice?: Selection }>, JsonObject>(
    'POST /models/choice',
    {
      handle(t, { body: q }) {
        const s = store(t);
        const choice = q.choice ?? null;
        if (q.scope === 'everyone') s.everyone(q.role, choice);
        else if (q.scope === 'bot') s.setBot(need(q.id, 'a bot'), q.role, choice);
        else if (q.scope === 'thread' || q.scope === 'automation' || q.scope === 'message')
          s.override({ kind: q.scope, id: need(q.id, 'an id'), role: q.role }, choice);
        else
          throw new XinuError(
            'unsupported',
            'space-level model defaults live in the home repo, not the runtime store',
          );
        return { status: 200, response: { revision: s.revision() } };
      },
    },
  );

  mount<RouteInput<{ role: Role; choice: Selection; keepPerBot: boolean }>, JsonObject>(
    'POST /models/everyone/preview',
    {
      handle(t, { body: q }) {
        const plan = previewEveryone(q.role, q.choice, { keepPerBot: q.keepPerBot }, botDeps(t, deps));
        return {
          status: 200,
          response: { revision: plan.revision, changes: plan.changes } as unknown as JsonObject,
        };
      },
    },
  );

  mount<RouteInput<{ role: Role; choice: Selection; keepPerBot: boolean; revision: number }>, JsonObject>(
    'POST /models/everyone/apply',
    {
      handle(t, { body: q }) {
        // Recompute the plan from the same inputs (deterministic), then apply it against the previewed revision.
        const plan = previewEveryone(q.role, q.choice, { keepPerBot: q.keepPerBot }, botDeps(t, deps));
        try {
          const applied = store(t).apply(q.revision, plan.writes);
          return {
            status: 200,
            response: { revision: applied.revision, inverse: applied.inverse } as unknown as JsonObject,
          };
        } catch (e) {
          return asConflict(e);
        }
      },
    },
  );

  mount<
    RouteInput<{ revision: number; writes: (Pick<SelectionWrite, 'key'> & Partial<SelectionWrite>)[] }>,
    JsonObject
  >('POST /models/everyone/undo', {
    handle(t, { body: q }) {
      try {
        const applied = store(t).apply(
          q.revision,
          // Over the wire a row is cleared by leaving its choice out.
          q.writes.map(({ key, choice }) => ({ key, choice: choice ?? null })),
        );
        return { status: 200, response: { revision: applied.revision } };
      } catch (e) {
        return asConflict(e);
      }
    },
  });

  mount<RouteInput, JsonObject>('GET /models/usage', {
    handle(t) {
      const now = clock.now();
      const zone = ownerZone(t);
      const providerCost = (provider: string, period: ReturnType<typeof dayOf>): number =>
        settled(t, { where: 'u.provider = ?', params: [provider], period });
      const profiles = usageView({
        control: control(),
        providerCost,
        today: dayOf(now, zone),
        month: monthOf(now, zone),
      });
      return { status: 200, response: { profiles } as unknown as JsonObject };
    },
  });
}

/** `previewEveryone`'s bot list and the space each bot is read in, from L04/L11's bot list (its first space). */
function botDeps(t: Parameters<BotList['list']>[0], deps: RoutesDeps): Parameters<typeof previewEveryone>[3] {
  const rows =
    deps
      .bots()
      ?.list(t)
      ?.filter((b) => b.state === 'active') ?? [];
  const spaceByBot = new Map(rows.map((b) => [b.slug, b.spaces[0]]));
  return {
    bots: () => rows.map((b) => b.slug),
    store: deps.store(t),
    spaceOf: (bot) => spaceByBot.get(bot),
  };
}

const need = (id: string | undefined, what: string): string => {
  if (id === undefined || id === '') throw new XinuError('invalid_argument', `this scope needs ${what}`);
  return id;
};
