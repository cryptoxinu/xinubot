import type {
  Json,
  ModelLeaveLessRequest,
  ModelLeavePlan,
  ModelLeavesAnswer,
  PlanLeaveWork,
  SignedOperation,
} from '@xinu/proto';
import { periodsNow } from '../engine/periods.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { Visibility } from '../gateway/private.ts';
import type { ModelFacts } from '../models/facts.ts';
import { planDoors } from '../models/plan-door.ts';
import type { ModelControl, PlanRuntime } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import { aloneChain, withSignIns } from '../runtime/alone-chain.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import type { LabelStore } from '../policy/types.ts';
import { NONE } from '../tools/labels.ts';
import type { PlanLeaves } from '../runtime/plan-leaves.ts';
import type { Automations, OwnRoutine } from '../scheduler/versions.ts';
import { shownName } from './automatic-words.ts';
import type { Resolver } from './resolver.ts';
import { ok } from './routes.ts';
import { rowsOf } from './sign-ins.ts';

/** What the sheet offers first: enough for a routine or two a day, and far from what a plan holds (R-637, point 3). */
const SUGGESTED = 20;

interface LeaveParts {
  clock: Clock;
  control: () => ModelControl;
  facts: () => ModelFacts;
  resolver: Resolver;
  labels: () => LabelStore;
  planLeaves: PlanLeaves;
  automations: () => Pick<Automations, 'ownOnes'> | null;
  /** Whether the word of the owner that nothing is paid beside a plan is signed and holds. */
  isPlanOnly: (runtime: PlanRuntime, id: string) => boolean;
  plansKnown: () => Promise<void>;
  /** What waits for a plan looks again. */
  wake: () => void;
}

const keyOf = (work: PlanLeaveWork): string => (work.kind === 'all' ? 'all' : `${work.bot}/${work.slug}`);
function workOf(key: string): PlanLeaveWork {
  const [bot = '', slug = ''] = key.split('/');
  return key === 'all' ? { kind: 'all' } : { kind: 'automation', bot, slug };
}

/**
 * Which work in the background may use a plan of the owner's, and how much of it a day (R-637, R-718). To allow it, or
 * more of it, takes a signature; less of it, or none, takes a tap.
 */
export function mountLeaveRoutes(p: LeaveParts): void {
  const routines = (r: Reader, deviceId: string): OwnRoutine[] => {
    const seen = new Visibility(r, deviceId);
    return p.automations()?.ownOnes(r, (thread) => seen.thread(thread)) ?? [];
  };

  function checkWork(r: Reader, deviceId: string, work: PlanLeaveWork): void {
    if (
      work.kind === 'automation' &&
      !routines(r, deviceId).some((x) => x.bot === work.bot && x.slug === work.slug)
    )
      throw new XinuError('not_found', 'there is no such routine of yours that asks a model');
  }

  /** A plan has a single line for all visible routines. If any can reach a paid key, say so first. */
  function nextAfter(r: Reader, account: string, all: readonly OwnRoutine[]): string | undefined {
    const control = p.control();
    const accounts = rowsOf(r);
    let other: string | undefined;
    for (const { bot, slug, threadId, choice: a } of all) {
      const { space } = a.delivery;
      const policy = contextPolicy(threadId === null ? NONE : p.labels().read(threadId).labels, space);
      const where = {
        bot,
        space,
        ...(threadId === null ? {} : { threadId }),
        alone: { plans: true, budgetMicro: a.budget.perRunMicro },
      };
      const found = p.resolver.resolve(r, a.model === 'background' ? 'background' : 'talk', where, {
        policy,
      });
      const own = withSignIns(control, a.models ?? [], space);
      const chain = aloneChain(
        control,
        own,
        found.chain,
        (id) => id !== account && p.planLeaves.coversWork(r, { bot, automation: slug, mandate: null }, id),
      );
      const next = control
        .choices(chain, policy)
        .find((c) => c.skipped === undefined && c.ref.profile !== account)?.ref;
      if (next === undefined) continue;
      const name = shownName(p.facts().all(), next);
      if (
        control.runtimeOf(next) === null &&
        accounts.some((x) => x.id === next.profile && x.auth === 'api_key')
      )
        return `${name} with a paid key`;
      other ??= name;
    }
    return other;
  }

  function view(r: Reader, deviceId: string): ModelLeavesAnswer {
    const standing = p.planLeaves.standing(r);
    const all = routines(r, deviceId);
    const nameOf = new Map(all.map((x) => [`${x.bot}/${x.slug}`, x.name]));
    const plans = rowsOf(r).flatMap((x): ModelLeavePlan[] => {
      const door = x.runtime === null ? undefined : planDoors.get(x.runtime);
      if (x.runtime === null || door === undefined) return [];
      const own = standing.filter((l) => l.account === x.id && (l.work === 'all' || nameOf.has(l.work)));
      const isSignedIn = door.signIn(x.id).step === 'signed_in';
      if (!isSignedIn && own.length === 0) return [];
      const not =
        p.planLeaves.unavailable ??
        (!isSignedIn
          ? 'Nobody is signed in there now'
          : x.isPaused
            ? 'This sign-in is paused'
            : !p.isPlanOnly(x.runtime, x.id)
              ? 'First say at this sign-in that its paid extra use is off'
              : undefined);
      const next = nextAfter(r, x.id, all);
      return [
        {
          ...{ account: x.id, label: x.label, says: door.unasked },
          ...(next === undefined ? {} : { next }),
          ...(not === undefined ? {} : { not }),
          leaves: own.map(({ work, turnsPerDay, usedToday }) => {
            const name = nameOf.get(work);
            return { work: workOf(work), ...(name === undefined ? {} : { name }), turnsPerDay, usedToday };
          }),
        },
      ];
    });
    const { day } = periodsNow(r, p.clock.now());
    return {
      plans,
      routines: all.map(({ bot, slug, name }) => ({ bot, slug, name })),
      suggested: SUGGESTED,
      newDayAt: day.to,
    };
  }
  const shown = (r: Reader, deviceId: string): { status: number; response: Json } => ok(view(r, deviceId));

  mount<RouteInput, Json>('GET /models/leaves', {
    prepare: p.plansKnown,
    handle: (t, _, c) => shown(t, c.deviceId),
  });

  mount<RouteInput<SignedOperation>, Json>('PUT /models/leaves', {
    prepare: p.plansKnown,
    handle(t, _, { signed, deviceId }) {
      if (signed?.kind !== 'plan_leave')
        throw new XinuError('approval_mismatch', 'the signature is for something else');
      const { account, work, turnsPerDay } = signed;
      const plan = view(t, deviceId).plans.find((x) => x.account === account);
      if (plan === undefined) throw new XinuError('not_found', 'there is no such plan that is signed in');
      if (plan.not !== undefined) throw new XinuError('conflict', plan.not);
      checkWork(t, deviceId, work);
      p.planLeaves.grantIn(t, { account, work: keyOf(work), turnsPerDay, by: deviceId });
      return shown(t, deviceId);
    },
    after: p.wake,
  });

  mount<RouteInput<ModelLeaveLessRequest>, Json>('POST /models/leaves/less', {
    prepare: p.plansKnown,
    handle(t, { body }, { deviceId }) {
      const { account, work, turnsPerDay } = body;
      checkWork(t, deviceId, work);
      p.planLeaves.narrowIn(t, { account, work: keyOf(work), turnsPerDay });
      return shown(t, deviceId);
    },
    after: p.wake,
  });
}
