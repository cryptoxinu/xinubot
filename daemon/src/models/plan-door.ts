import { Registry } from '../registry.ts';
import type { Store } from '../store/index.ts';
import { Profiles } from './profiles.ts';
import type { Effort, PlanRuntime } from './types.ts';

/** Where the owner's sign-in at a vendor's program stands. */
export type PlanSignIn =
  | { step: 'signed_out' }
  /** The address is masked. */
  | { step: 'signed_in'; plan?: string; email?: string }
  /** A page to open on any device, with the code to type there; or a command to run on the Mac itself. */
  | { step: 'waiting'; verificationUrl?: string; userCode?: string; command?: string }
  | { step: 'lost'; since: number }
  | { step: 'failed'; reason: string };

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

export type ModelsOfPlan = (profile: string) => PlanModel[];

/** What the page of the sign-ins needs of a vendor's program (R-563). `profile`: the id of the `accounts` row. */
export interface PlanDoor {
  runtime: PlanRuntime;
  /** The program of the vendor, whoever is signed in. */
  program(): { step: 'not_installed' | 'installing' | 'ready' | 'failed'; reason?: string };
  /** Begins to install it, and returns at once. */
  install(): void;
  signIn(profile: string): PlanSignIn;
  /** Begins a sign-in, and installs the program first if need be. The state is read again afterwards. */
  start(profile: string): Promise<void>;
  /** Gives up one that waits. */
  cancel(profile: string): Promise<void>;
  /**
   * Ends what runs with it, and takes away all that is kept of it. Called whenever a sign-in is taken away, also when
   * nobody is signed in as far as `signIn` knows. When it throws, it is called again.
   */
  signOut(profile: string): Promise<void>;
  models: ModelsOfPlan;
  /** Null: the program has not said. */
  room(profile: string): { usedPct: number; fullAgainAt?: number } | null;
  /**
   * What the owner confirms before private content goes there, and where it is set: whole sentences for the owner, true
   * also when the vendor moves the menu.
   */
  training: { ask: string; where: string };
}

export const planDoors = new Registry<PlanRuntime, PlanDoor>('plan door');

/** In `wire` only. */
export function registerPlanDoor(door: PlanDoor): void {
  planDoors.add(door.runtime, door);
}

/** Enough of an address for its owner to know it by. */
export function maskedAddress(address: string): string {
  const at = address.lastIndexOf('@');
  return at < 1 ? '…' : `${address.charAt(0)}…${address.slice(at)}`;
}

/** The models that the owner's settings name for a sign-in, for a program that has no list of its own. */
export function configuredModels(store: () => Store): ModelsOfPlan {
  const profiles = new Profiles(store, []);
  return (profile) =>
    (profiles.read().profiles.find((p) => p.profile === profile)?.models ?? []).map((m) => ({
      ...{ id: m.id, efforts: m.efforts ?? [], takesImages: m.capabilities.includes('images') },
      ...{ contextTokens: m.contextTokens, maxOutputTokens: m.maxOutputTokens },
    }));
}
