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
import type { LeaveNow, PlanLeaves } from '../runtime/plan-leaves.ts';
import type { Automations } from '../scheduler/versions.ts';
import { shownName } from './automatic-words.ts';
import type { Resolver } from './resolver.ts';
import { HOME_SPACE, ok } from './routes.ts';
import { rowsOf } from './sign-ins.ts';

/** What the sheet offers first: enough for a routine or two a day, and far from what a plan holds (R-637, point 3). */
const SUGGESTED = 20;

interface LeaveParts {
  clock: Clock;
  control: () => ModelControl;
  facts: () => ModelFacts;
  resolver: Resolver;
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
  const routines = (r: Reader, deviceId: string): ModelLeavesAnswer['routines'] => {
    const seen = new Visibility(r, deviceId);
    return p.automations()?.ownOnes(r, (thread) => seen.thread(thread)) ?? [];
  };

  /** Who goes on when this plan has nothing left for today: a model with a key, or another plan that is allowed too. */
  function nextAfter(r: Reader, account: string, standing: readonly LeaveNow[]): string | undefined {
    const plans = new Set(rowsOf(r).flatMap((x) => (x.runtime === null ? [] : [x.id])));
    const isAllowed = (id: string): boolean =>
      !plans.has(id) || standing.some((l) => l.account === id && l.work === 'all' && l.turnsPerDay > 0);
    const where = { space: HOME_SPACE, alone: { plans: true, budgetMicro: 0 } };
    const next = p.resolver
      .resolve(r, 'background', where)
      .chain.find((ref) => ref.profile !== undefined && ref.profile !== account && isAllowed(ref.profile));
    return next === undefined ? undefined : shownName(p.facts().all(), next);
  }

  function view(r: Reader, deviceId: string): ModelLeavesAnswer {
    const standing = p.planLeaves.standing(r);
    const all = routines(r, deviceId);
    const nameOf = new Map(all.map((x) => [`${x.bot}/${x.slug}`, x.name]));
    const plans = rowsOf(r).flatMap((x): ModelLeavePlan[] => {
      const door = x.runtime === null ? undefined : planDoors.get(x.runtime);
      if (x.runtime === null || door === undefined) return [];
      const own = standing.filter((l) => l.account === x.id);
      const isSignedIn = door.signIn(x.id).step === 'signed_in';
      if (!isSignedIn && own.length === 0) return [];
      const not = !isSignedIn
        ? 'Nobody is signed in there now'
        : x.isPaused
          ? 'This sign-in is paused'
          : !p.isPlanOnly(x.runtime, x.id)
            ? 'First say at this sign-in that its paid extra use is off'
            : undefined;
      const { runtime } = x;
      const vendor = p
        .facts()
        .vendors()
        .find((v) => v.plans?.includes(runtime));
      const next = nextAfter(r, x.id, standing);
      return [
        {
          ...{ account: x.id, name: vendor?.name ?? x.label, label: x.label, says: door.unasked },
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
    return { plans, routines: all, suggested: SUGGESTED, newDayAt: day.to };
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
      const isThere = (x: { bot: string; slug: string }): boolean =>
        work.kind === 'automation' && x.bot === work.bot && x.slug === work.slug;
      if (work.kind === 'automation' && !routines(t, deviceId).some(isThere))
        throw new XinuError('not_found', 'there is no such routine of yours that asks a model');
      p.planLeaves.grantIn(t, { account, work: keyOf(work), turnsPerDay, by: deviceId });
      return shown(t, deviceId);
    },
    after: p.wake,
  });

  mount<RouteInput<ModelLeaveLessRequest>, Json>('POST /models/leaves/less', {
    prepare: p.plansKnown,
    handle(t, { body }, { deviceId }) {
      const { account, work, turnsPerDay } = body;
      p.planLeaves.narrowIn(t, { account, work: keyOf(work), turnsPerDay });
      return shown(t, deviceId);
    },
    after: p.wake,
  });
}
