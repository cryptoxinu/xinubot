import { onBotRemoved } from '../bots/ends.ts';
import type { RunContext } from '../engine/types.ts';
import type { Reader } from '../engine/rows.ts';
import { onCardAnswer, onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { ContextPolicy, ModelControl, ModelRef } from '../models/types.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import type { Tx } from '../store/index.ts';
import { Changes } from './changes.ts';
import { registerModelCard } from './for-bots.ts';
import { Places } from './places.ts';
import { Resolver } from './resolver.ts';
import { mountRoutes } from './routes.ts';
import { type Answered, noteStandIn } from './stand-in.ts';
import { CHANGED, ModelTalk } from './talk.ts';
import type { Resolved, Role, Where } from './types.ts';

/** What the lane gives to the rest of the daemon. */
export interface ModelChoice {
  /** Which model, through which sign-in, and why. For a talk without content of others `policy` can be left out. */
  resolve(role: Role, where: Where, policy?: ContextPolicy): Resolved;
  /** Tells the owner of a talk, or keeps with the run, when another model answered than the one that was chosen. */
  answered(ctx: Pick<RunContext, 'run' | 'commit'>, a: Answered): void;
  /** Tells the owner in one line which models turned their order down, with the others to try it with (R-547). */
  turnedDown(ctx: Pick<RunContext, 'run' | 'commit'>, by: readonly ModelRef[]): void;
  /** For writing to other people: a card that asks which model may take over. Gives its id. */
  askForWriting(t: Tx, a: { threadId: string; runId: string; bot: string; space: string }): string;
}

declare module '../host.ts' {
  interface PortMap {
    modelChoice: ModelChoice;
  }
}

/** The owner's control over which model works where (R-148). When it is off, each bot has what it is set up with. */
export function modelControlModule(): DaemonModule {
  return {
    name: 'model-control',
    core: false,
    requires: [],
    wire(h: Host) {
      const { clock } = h;
      const control = (): ModelControl => h.port('modelControl');
      const maybeControl = (): ModelControl | null => h.optional('modelControl');
      const roster = () => h.optional('roster');
      const policy = () => h.port('policyChanges');
      const places = new Places({ clock, home: () => h.optional('homeRepo'), roster });
      const resolver = new Resolver({ clock, places, roster, control: maybeControl });
      const changes = new Changes({
        clock,
        newId: idMaker(clock),
        places,
        resolver,
        roster,
        control,
        policy,
      });
      const signals = () => h.port('signals');
      const talk = new ModelTalk({
        clock,
        control: maybeControl,
        changes,
        places,
        resolver,
        policy,
        signals,
      });

      h.provide('modelChoice', {
        resolve: (role, where, given) =>
          h.store.readTx((r: Reader) =>
            resolver.resolve(r, role, where, given === undefined ? {} : { policy: given }),
          ),
        answered: (ctx, a) => noteStandIn(ctx, { clock, control: maybeControl, store: () => h.store }, a),
        turnedDown: (ctx, by) => ctx.commit((t) => talk.turnedDown(t, ctx.run, by)),
        askForWriting: (t, a) => talk.askForWriting(t, a),
      });

      mountRoutes({ clock, control, roster, places, resolver, changes });
      registerTurnHandler('model-control', 10, talk.answer);
      onCardAnswer('model_picker', talk.onCard);
      registerModelCard({ store: () => h.store, talk });
      onNoticeAction(CHANGED, talk.onUndo);
      onBotRemoved((t, { slug }) => changes.removed(t, slug));
    },
  };
}
