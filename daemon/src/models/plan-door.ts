import { Registry } from '../registry.ts';
import type { SwitchEnd } from './switch-policy.ts';
import type { Effort, PlanRuntime } from './types.ts';

/** Where the owner's sign-in at a vendor's program stands. */
export type PlanSignIn =
  /** `isLeaving`: the owner has signed out, and the vendor has not confirmed it yet. Nothing uses it any more. */
  | { step: 'signed_out'; isLeaving?: true }
  /** The address is masked. */
  | {
      step: 'signed_in';
      plan?: string;
      email?: string;
      /** When the company is expected to end it, where its program says so. Using it can move that on. */
      endsAt?: number;
      /** Since when it names that time. */
      endsSaidAt?: number;
    }
  /**
   * A page to open on any device: `userCode` is typed there, or the page shows a code that comes back through `code`
   * (`takesCode`). Without a page it is still on its way. `isRefused`: the code that came back last did not fit.
   */
  | {
      step: 'waiting';
      verificationUrl?: string;
      userCode?: string;
      takesCode?: true;
      isRefused?: true;
    }
  | { step: 'lost'; since: number }
  | { step: 'failed'; reason: string };

/** What a program says of its allowance. */
export interface PlanRoom {
  usedPct: number;
  fullAgainAt?: number;
}

/** A model that a plan offers, as the vendor's program names it. What the program does not say is left out. */
export interface PlanModel {
  id: string;
  name?: string;
  description?: string;
  isDefault?: boolean;
  efforts: Effort[];
  takesImages: boolean;
  contextTokens?: number;
  maxOutputTokens?: number;
  /** The vendor has refused it to this plan. It stays in the list with that reason, and nothing takes it. */
  notInPlan?: true;
}
/** What a model says that the plan of its sign-in does not hold. */
export const NOT_IN_PLAN = 'not in your plan';
/** What a plan needs before it is asked anything, as it could cost more than its price. */
export const EXTRA_USE_OPEN = 'needs your word that its paid extra use is off';

export type ModelsOfPlan = (profile: string) => PlanModel[];

/**
 * What the page of the sign-ins needs of a vendor's program, which alone uses the plan and keeps its sign-in (R-114,
 * R-563). `profile`: the id of the `accounts` row.
 */
export interface PlanDoor {
  runtime: PlanRuntime;
  /** The program of the vendor, whoever is signed in. */
  program(): { step: 'not_installed' | 'installing' | 'ready' | 'failed'; reason?: string };
  /** Begins to install it, and returns at once. */
  install(): void;
  signIn(profile: string): PlanSignIn;
  /** Begins a sign-in, and installs the program first if need be. The state is read again afterwards. */
  start(profile: string): Promise<void>;
  /** Hands on the code that the page of the vendor showed. It is kept nowhere. */
  code?(profile: string, code: string): Promise<void>;
  /** Gives up one that waits. */
  cancel(profile: string): Promise<void>;
  /** Ends what runs with it. */
  stop(profile: string): Promise<void>;
  /**
   * Ends what runs with it, has the vendor end the sign-in, and takes away all that is kept of it. Called whenever a
   * sign-in is taken away, also when nobody is signed in as far as `signIn` knows. It throws when the vendor was not
   * told; then what is needed to tell them stays, nothing uses it, and it is called again for a day.
   */
  signOut(profile: string): Promise<void>;
  /** Takes away all that is kept of it, whatever the vendor has heard. */
  forget(profile: string): Promise<void>;
  /** How the owner ends the sign-in at the vendor by hand, as the end of a sentence. */
  removeBy: string;
  models: ModelsOfPlan;
  /** Null: the program has not said. */
  room(profile: string): PlanRoom | null;
  /** A digest of who is signed in, for a comparison and nothing else. Null: nobody knows. */
  account?(profile: string): string | null;
  /** What the owner confirms before private content goes there, and where it is set. */
  training: { ask: string; where: string };
  /**
   * What the company says of work that nobody just began, and what could come of it: the sheet with which the owner allows
   * that shows it once (R-637, R-718). It is read on the company's own pages, whose dates stand in the ruling.
   */
  unasked: string;
  /** Its program never gets a value of the vault, so a talk that goes on with one is better off elsewhere (R-728). */
  isWithoutVault?: true;
}

// Local erasure is available even when a program cannot be offered or started.
export const planCleanup = new Registry<PlanRuntime, (account: string) => Promise<void>>(
  'local plan cleanup',
);
export const planDoors = new Registry<PlanRuntime, PlanDoor>('plan door');

/** What the program said last, unless its time of reset has passed since. Then the plan is full again, or nobody knows. */
export function roomNow(door: Pick<PlanDoor, 'room'>, profile: string, now: number): PlanRoom | null {
  const room = door.room(profile);
  return room?.fullAgainAt !== undefined && room.fullAgainAt <= now ? null : room;
}
export const accountAt = (runtime: PlanRuntime, profile: string): string | null =>
  planDoors.get(runtime)?.account?.(profile) ?? null;
/** A sign-in as the rule for switching looks at it: of a plan with who is signed in there. */
export const endOf = (p: SwitchEnd & { profile: string }): SwitchEnd =>
  p.runtime === undefined ? p : { ...p, account: accountAt(p.runtime, p.profile) };

/** In `wire` only. Without a door a plan can be set up in the settings alone, and Automatic does not use it. */
export function registerPlanDoor(door: PlanDoor): void {
  planDoors.add(door.runtime, door);
}

/** Enough of an address for its owner to know it by. */
export function maskedAddress(address: string): string {
  const at = address.lastIndexOf('@');
  return at < 1 ? '…' : `${address.charAt(0)}…${address.slice(at)}`;
}
