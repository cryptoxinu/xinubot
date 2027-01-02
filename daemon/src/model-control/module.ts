import type { Only } from '../bots/bot-file.ts';
import { onBotRemoved } from '../bots/ends.ts';
import { registerConnectionSource } from '../connections/registry.ts';
import type { Run, RunContext } from '../engine/types.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import { onCardAnswer, onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import { isHosted } from '../installation/payer.ts';
import { idMaker } from '../ids.ts';
import type { ModelFacts } from '../models/facts.ts';
import { planDoors } from '../models/plan-door.ts';
import type { ContextPolicy, ModelControl, ModelRef, PlanRuntime, Skipped } from '../models/types.ts';
import { promptPart } from '../prompt/parts.ts';
import { PlanLeaves } from '../runtime/plan-leaves.ts';
import { planLanes } from '../runtime/runtimes.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import type { Tx } from '../store/index.ts';
import type { AnsweredBy } from '../store/messages.ts';
import { NONE } from '../tools/labels.ts';
import { AccountPool } from './account-pool.ts';
import { checkOnly } from './agents.ts';
import { answeredBy, shownName } from './automatic-words.ts';
import { takeBackBounds } from './bounds.ts';
import { Changes } from './changes.ts';
import { chosenAt } from './chosen-at.ts';
import { mountLeaveRoutes } from './leaves.ts';
import { registerModelCard } from './for-bots.ts';
import { namedOfSignIns } from './disowned.ts';
import { Places } from './places.ts';
import { Resolver } from './resolver.ts';
import { type OtherMaker, otherMaker } from './other-maker.ts';
import { mountPickerRoutes } from './picker-routes.ts';
import { mountProgramRoutes } from './program-routes.ts';
import { HOME_SPACE, mountRoutes } from './routes.ts';
import { signInSource } from './sign-in-source.ts';
import { SignIns } from './sign-ins.ts';
import { type Answered, noteStandIn } from './stand-in.ts';
import { CHANGED, ModelTalk } from './talk.ts';
import type { Answers, ByAutomatic, Resolved, Role, Where } from './types.ts';

/** What the lane gives to the rest of the daemon. */
export interface ModelChoice {
  /** Which model, through which sign-in, and why. For a talk without content of others `policy` can be left out. */
  resolve(role: Role, where: Where, policy?: ContextPolicy): Resolved;
  /** Tells the owner of a talk, or keeps with the run, when another model answered than the one that was chosen. */
  answered(ctx: Pick<RunContext, 'run' | 'commit'>, a: Answered): void;
  /** What a talk keeps with an answer: who gave it, and for one of Automatic's the line under it (R-563). */
  answeredBy(a: {
    ref: ModelRef;
    passed: readonly Skipped[];
    chain: readonly ModelRef[];
    automatic?: ByAutomatic;
  }): AnsweredBy;
  /** Tells the owner in one line which models turned their order down, with the others to try it with (R-547). Once for a run. */
  turnedDown(t: Tx, run: Run, by: readonly ModelRef[]): void;
  /**
   * Who may be asked beside `first`, the model that has answered: one of another company, or why nobody (R-591).
   * `wanted`: the most that it may cost, in millionths of a dollar.
   */
  otherMaker(r: Reader, where: Where, o: { first: ModelRef; wanted: number }): OtherMaker;
  /** Whether the bot may ask this model at all: one that is kept to an agent asks no other (R-736). */
  mayAsk(bot: string, ref: ModelRef): boolean;
  /** The same of a run at work, which may also ask whom the owner chose or named for what it `answers`. */
  mayWork(run: Run, ref: ModelRef, answers?: Answers): boolean;
  /** Whether the owner said of this message who is to answer it, by a tap or by name (R-736). */
  isForOne(r: Reader, messageId: string, space: string): boolean;
  /** The same of a name alone. Nobody else is given such a message before that one has answered it. */
  isNamed(r: Reader, messageId: string, space: string): boolean;
  /** Whether the bot is kept to an agent, and nobody may stand in for it. */
  isKept(bot: string): boolean;
  /** For a bot that is still to be made. `known` comes back when the programs of the plans have been looked at. */
  agents: { check(r: Reader, only: Only, spaces: readonly string[]): void; known(): Promise<void> };
  /** The name of a model as the owner reads it. */
  nameOf(ref: ModelRef): string;
  /** When the owner last chose the model that this run begins with; 0 when they never did. */
  chosenAt(r: Reader, run: Run): number;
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
      const facts = (): ModelFacts | null => h.optional('modelFacts');
      const policy = () => h.port('policyChanges');
      const wake = (): void => h.optional('signals')?.limitChanged();
      const places = new Places({ clock, home: () => h.optional('homeRepo'), roster, wake });
      // R-637: the one place that decides whether a leave covers a run. The gates and the resolver only ask it; its
      // `look` reads through the caller's own reader and writes nothing.
      const planLeaves = new PlanLeaves({ store: () => h.store, clock, isHosted: () => isHosted(h) });
      const leaveCovers = (r: Reader, run: { id: string; attended: boolean }): boolean =>
        planLeaves.look(r, run);
      const isVaultRead = (threadId: string): boolean => h.optional('vaultUse')?.isRead?.(threadId) === true;
      const isPlanOnly = (runtime: PlanRuntime, id: string): boolean =>
        planLanes.get(runtime)?.billingSafe(id) ?? false;
      const pool: AccountPool = new AccountPool({
        ...{ clock, control: maybeControl, facts, isPlanOnly },
        inUse: (r) => resolver.resolve(r, 'talk', { space: HOME_SPACE }).now?.profile,
      });
      h.provide('accountPool', pool);
      const resolver: Resolver = new Resolver({
        ...{ clock, places, roster, control: maybeControl, facts, leaveCovers, isVaultRead, pool },
      });
      const changes = new Changes({
        clock,
        newId: idMaker(clock),
        places,
        resolver,
        roster,
        control,
        policy,
        facts,
      });
      const signals = () => h.port('signals');
      const talk = new ModelTalk({
        ...{ clock, control: maybeControl, facts, changes, places, resolver, policy, signals },
      });

      // One that is off or paused says so itself, at its door.
      const plansKnown = async (): Promise<void> => {
        const modules = new Set(planDoors.keys().flatMap((runtime) => planDoors.moduleOf(runtime) ?? []));
        await Promise.allSettled([...modules].map((name) => h.need(name)));
      };
      h.provide('modelChoice', {
        resolve: (role, where, given) =>
          h.store.readTx((r: Reader) =>
            resolver.resolve(r, role, where, given === undefined ? {} : { policy: given }),
          ),
        answered: (ctx, a) =>
          noteStandIn(ctx, { clock, control: maybeControl, facts, store: () => h.store }, a),
        answeredBy: (a) => answeredBy(facts()?.all() ?? [], a),
        turnedDown: (t, run, by) => talk.turnedDown(t, run, by),
        otherMaker: (r, where, o) =>
          otherMaker(r, { clock, control: maybeControl, facts, leaveCovers }, where, o),
        mayAsk: (bot, ref) => h.store.readTx((r: Reader) => resolver.mayAsk(r, bot, ref)),
        mayWork: (run, ref, answers) => h.store.readTx((r: Reader) => resolver.mayWork(r, run, ref, answers)),
        isForOne: (r, messageId, space) => resolver.isForOne(r, messageId, space),
        isNamed: (r, messageId, space) => resolver.isNamed(r, messageId, space),
        isKept: (bot) => h.store.readTx((r: Reader) => resolver.isKept(r, bot)),
        agents: {
          check: (r, only, spaces) => checkOnly(r, { control, facts, roster }, only, spaces),
          known: () => plansKnown(),
        },
        nameOf: (ref) => shownName(facts()?.all() ?? [], ref),
        chosenAt: (r, run) => chosenAt(r, resolver, run),
        askForWriting: (t, a) => talk.askForWriting(t, a),
      });

      const need = (): ModelFacts => h.port('modelFacts');
      const signIns = new SignIns({
        ...{ clock, newId: idMaker(clock), control, facts: need, roster, places },
        connections: () => h.port('connections'),
        audit: () => h.optional('audit'),
        isPlanOnly,
        isHosted: () => isHosted(h),
        pool,
      });
      mountRoutes({
        ...{ clock, control, roster, places, resolver, changes, signIns },
        prices: () => h.optional('prices'),
      });
      h.provide('keyDoor', signIns.openFor);
      mountPickerRoutes({
        ...{ clock, control, facts: need, resolver, roster, signIns, policy },
        checks: { control, roster },
        changes,
        store: () => h.store,
        log: () => h.log,
        plansKnown,
        modelsBack: (t) => h.optional('signals')?.modelsBack(t),
      });
      // The list of dates gives the one notice before a sign-in ends.
      h.extend('dates', (dates) =>
        dates.register('model-accounts', () =>
          h.store
            .readTx((r) => pool.ends(r))
            .map(({ name, at }) => ({
              ...{ kind: 'model_account', name: `Sign-in of ${name}`, at },
              action: 'Open your models and sign in to it again.',
            })),
        ),
      );
      promptPart(
        'volatile',
        ({ runId }) => {
          const text = h.store.readTx((r) => {
            const run = findRun(r, runId);
            return run === null ? '' : pool.news(r, run.space);
          });
          return Promise.resolve({ accounts: text, labels: NONE });
        },
        ['accounts'],
      );
      mountLeaveRoutes({
        ...{ clock, control, facts: need, resolver, planLeaves, plansKnown },
        labels: () => h.port('labels'),
        automations: () => h.optional('automations'),
        isPlanOnly,
        wake,
      });
      mountProgramRoutes({ plansKnown, audit: () => h.optional('audit') });
      registerConnectionSource(
        'provider',
        signInSource({ store: () => h.store, helper: () => h.port('helper') }),
      );
      registerTurnHandler('model-control', 10, talk.answer);
      onCardAnswer('model_picker', talk.onCard);
      registerModelCard({ store: () => h.store, talk });
      onNoticeAction(CHANGED, talk.onUndo);
      onBotRemoved((t, { slug }) => changes.removed(t, slug));
      h.extend('devices', (d) =>
        d.onDisowned((t, gone) => [
          ...changes.takeBack(t, gone),
          ...takeBackBounds(t, gone, clock.now()),
          ...planLeaves.takeBackIn(t, gone.devices),
          ...namedOfSignIns(t, gone.devices),
        ]),
      );
    },
  };
}
