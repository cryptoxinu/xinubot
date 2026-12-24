/**
 * The model-control lane (L40) as a daemon module. It sits above L04's model layer and adds three things:
 *
 * 1. A durable `SelectionStore` (the `model_choices` table) behind the `modelChoice` port, so the agent loop's
 *    resolver and the Models routes read and write the owner's scoped model choices through one seam.
 * 2. The one resolver (`resolve`) exposed on that port, which walks the fixed scope order and returns which chain,
 *    which profiles and why (L40-A8). The agent loop consults it first and falls back to a bot's configured models
 *    only when no choice is set at any scope.
 * 3. The Fixed and Balanced switching orders, installed on L04 through `modelControl.orderChain`. The installation is
 *    an `extend` of the `modelControl` port, so it is dropped cleanly when the models module is off (R-137): this is
 *    how the lane is "off when modelControl is absent".
 *
 * `orderChain` is a single global seam that L04 runs once per request with only the chain, policy and effort — it is
 * told neither the role nor the scope, so it cannot pick a per-selection mode. The installed order therefore reads one
 * global mode: Balanced when the owner has set any `everyone`-level choice to `balanced` ("balance across my
 * accounts"), and Fixed otherwise. Fixed is also the default, and even on its own it is an improvement over no order
 * at all: it moves a profile that is cooling, out of quota, signed out or paused to `skipped` so L04 sends it no
 * request and returns to the first choice on its own once a reset passes (no second hop, no flapping).
 */
import type { DaemonModule, Host } from '../host.ts';
import type { AllowedChain, ChainOrder, ModelControl } from '../models/types.ts';
import { SqliteSelectionStore } from './db-store.ts';
import { type ResolveInput, resolve as resolveChoice } from './resolver.ts';
import { mountRoutes } from './routes.ts';
import type { SelectionStore } from './store.ts';
import { balancedOrder, fixedOrder } from './switching.ts';
import type { Resolved, Role } from './types.ts';

/** What the lane offers the rest of the daemon: the durable store and the one resolver, behind one port. */
export interface ModelChoice {
  /** The durable selection store the Models surface reads and writes. */
  readonly store: SelectionStore;
  /** Resolve a role in a context against the stored choices and L04's live policy and profile state (L40-A8). */
  resolve: (a: ResolveInput) => Resolved;
}

declare module '../host.ts' {
  interface PortMap {
    modelChoice: ModelChoice;
  }
}

const ROLES: readonly Role[] = ['talk', 'write_out', 'background', 'vision'];

/** What the dispatcher needs from L04: the live profile states and the concrete expansion of a chain. */
export interface OrderDeps {
  profiles: () => ReturnType<ModelControl['profiles']>;
  choices: (
    chain: Parameters<ModelControl['choices']>[0],
    policy: Parameters<ModelControl['choices']>[1],
  ) => ReturnType<ModelControl['choices']>;
}

/**
 * The one `ChainOrder` installed on L04. Because the seam is told neither role nor scope, it reads one global mode:
 * Balanced when the owner has set any `everyone`-level choice to `balanced`, Fixed otherwise. The predicate is read on
 * every request, so turning the global Balanced switch on or off takes effect from the next request without a restart.
 *
 * `store` is an accessor, not a `SelectionStore`, so the store is built on first request and never while wiring (where
 * reading `h.store` throws). `orderChain` only installs this closure; the store is not touched until the first turn.
 */
export function chosenOrder(store: () => SelectionStore, deps: OrderDeps): ChainOrder {
  const fixed = fixedOrder(deps);
  const balanced = balancedOrder(deps);
  const globalBalanced = (): boolean =>
    ROLES.some((role) => store().read({ kind: 'everyone', role })?.mode === 'balanced');
  return (chain, req) => (globalBalanced() ? balanced : fixed)(chain, req);
}

export function modelControlModule(): DaemonModule {
  return {
    name: 'model-control',
    core: false,
    // The store is the core store (always present); modelControl and allowedChain are read lazily and the one hard
    // dependency, the switching order, is an `extend` that drops itself when modelControl is off.
    requires: [],
    wire(h: Host) {
      const { clock } = h;
      // The store reads `h.store`, which throws while wiring, so it is built on first use (after reconcile).
      let made: SqliteSelectionStore | null = null;
      const store = (): SelectionStore => (made ??= new SqliteSelectionStore(h.store, clock));
      const control = (): ModelControl => h.port('modelControl');
      const allowed = (): AllowedChain => h.port('allowedChain');

      const port: ModelChoice = {
        get store(): SelectionStore {
          return store();
        },
        resolve: (a) => resolveChoice(a, { store: store(), allowed: allowed(), control: control() }),
      };
      h.provide('modelChoice', port);

      // Install the switching order on L04. `extend` runs after every module is wired, and is dropped if nobody
      // provides `modelControl`, which is exactly "off when modelControl is absent" (R-137).
      h.extend('modelControl', (mc) => {
        mc.orderChain(
          chosenOrder(store, { profiles: () => mc.profiles(), choices: (c, p) => mc.choices(c, p) }),
        );
      });

      mountRoutes({
        store: (t) => (made ??= new SqliteSelectionStore(h.store, clock)).within(t),
        resolve: port.resolve,
        control,
        allowed,
        bots: () => h.optional('botList'),
        clock,
      });
    },
  };
}
