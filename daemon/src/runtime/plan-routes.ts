/** The owner's plans at the command line, whichever vendor's program is behind them (L32, L39). */
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { type PlanDoor, type PlanSignIn, planDoors } from '../models/plan-door.ts';
import { planSignInOf } from '../models/profiles.ts';
import { PLAN_RUNTIMES } from '../models/types.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Store } from '../store/index.ts';

/** What stands at the door, as one sentence for the owner. */
function sentence(door: PlanDoor, s: PlanSignIn): string {
  const program = door.program();
  if (program.step === 'installing') return 'the program is being installed; ask again in a minute';
  if (program.step === 'failed')
    return `the program could not be installed: ${program.reason ?? 'no reason'}`;
  switch (s.step) {
    case 'signed_in':
      return `signed in${s.email === undefined ? '' : ` as ${s.email}`}${s.plan === undefined ? '' : `, plan ${s.plan}`}`;
    case 'waiting':
      if (s.command !== undefined) return s.command;
      return s.verificationUrl === undefined
        ? 'the sign-in is being prepared; ask again in a moment'
        : `open ${s.verificationUrl} on any device and type the code ${s.userCode ?? ''}`;
    case 'lost':
      return 'the sign-in is no longer good; begin it again';
    case 'failed':
      return `the sign-in did not work: ${s.reason}`;
    case 'signed_out':
      return 'nobody is signed in';
  }
}

const answerOf = (door: PlanDoor, account: string): JsonObject => {
  const signIn = door.signIn(account);
  return {
    ...{ runtime: door.runtime, account, program: null, installation: door.program().step },
    ...{ done: signIn.step === 'signed_in', state: signIn.step, step: sentence(door, signIn) },
    // A model that waits at the owner's own page needs both by themselves.
    ...(signIn.step === 'waiting' && signIn.verificationUrl !== undefined
      ? { verificationUrl: signIn.verificationUrl, userCode: signIn.userCode ?? '' }
      : {}),
  };
};

/** Begins a sign-in and says what the owner does next. */
export async function startedAt(door: PlanDoor, account: string): Promise<JsonObject> {
  await door.start(account);
  return answerOf(door, account);
}

export function mountPlanRoutes(o: { store: () => Store }): void {
  const doorOf = (runtime: string | undefined): PlanDoor => {
    const known = PLAN_RUNTIMES.find((r) => r === runtime);
    const door = known === undefined ? undefined : planDoors.get(known);
    if (door === undefined)
      throw new XinuError('not_found', `there is no program ${runtime ?? ''} for a plan`);
    return door;
  };
  const same = (
    _t: unknown,
    _q: unknown,
    _c: unknown,
    prepared: unknown,
  ): { status: number; response: Json } => ({
    status: 200,
    response: prepared as Json,
  });
  const programOf = (door: PlanDoor): JsonObject => {
    const { step, reason } = door.program();
    return { runtime: door.runtime, step, reason: reason ?? null };
  };
  mount<RouteInput, Json>('GET /runtime/status/{runtime}', {
    prepare: (q) => Promise.resolve(programOf(doorOf(q.params['runtime']))),
    handle: same,
  });
  mount<RouteInput, Json>('POST /runtime/install/{runtime}', {
    prepare: (q) => {
      const door = doorOf(q.params['runtime']);
      if (door.program().step !== 'ready') door.install();
      return Promise.resolve(programOf(door));
    },
    handle: same,
  });
  mount<RouteInput, Json>('GET /runtime/login/{account}', {
    prepare: (q) => {
      const account = q.params['account'] ?? '';
      const signIn = planSignInOf(o.store(), account);
      if (signIn === null) throw new XinuError('invalid_argument', `${account} is not a plan sign-in`);
      return Promise.resolve(answerOf(doorOf(signIn.runtime), account));
    },
    handle: same,
  });
}
