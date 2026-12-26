/** The Claude plan at the owner's page of the sign-ins. The vendor's program signs in by itself; this says how, and what is known. */
import { rm } from 'node:fs/promises';
import type { ModelsOfPlan, PlanDoor } from '../../models/plan-door.ts';
import { maskedAddress } from '../../models/plan-door.ts';
import { planSignInOf } from '../../models/profiles.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { forgetAccount, lastAccount, loginEnded } from './billing.ts';
import type { PlanHolds } from './holds.ts';
import type { Installer } from './installer.ts';

export interface ClaudeDoorParts {
  store: () => Store;
  /** Under which slug a sign-in is billed. */
  provider: (profile: string) => string;
  holds: PlanHolds;
  installer: Installer;
  isReady: () => boolean;
  clock: Clock;
  /** The folder of a sign-in; refuses a name that leads out of it. */
  loginDir: (profile: string) => string;
  /** What the owner runs to sign in. */
  step: (profile: string) => Promise<string>;
  models: ModelsOfPlan;
}

export function claudeDoor(o: ClaudeDoorParts): PlanDoor {
  const { store, holds, installer } = o;
  /** The step that was given for a sign-in, until a talk shows who is signed in. */
  const given = new Map<string, string>();
  return {
    runtime: 'claude',
    program: () => installer.step(o.isReady()),
    install: () => installer.start(),
    signIn: (profile) => {
      const since = holds.signInLostSince({ provider: o.provider(profile), profile });
      const seen = store().readTx((r) => lastAccount(r, profile));
      const command = given.get(profile);
      // The program names its account when a talk begins, and not before.
      if (seen !== null && since === null)
        return {
          step: 'signed_in',
          ...(seen.email === undefined ? {} : { email: maskedAddress(seen.email) }),
        };
      if (command !== undefined) return { step: 'waiting', command };
      return since === null ? { step: 'signed_out' } : { step: 'lost', since };
    },
    start: async (profile) => {
      if (!(await installer.check()).ready) return installer.start();
      given.set(profile, await o.step(profile));
      // Who is there shows with the first answer alone. A hold of before would keep that first question away for good.
      holds.signInOk({ provider: o.provider(profile), profile });
    },
    cancel: (profile) => {
      given.delete(profile);
      return Promise.resolve();
    },
    signOut: async (profile) => {
      given.delete(profile);
      await rm(o.loginDir(profile), { recursive: true, force: true });
      holds.forget(profile);
      const isStaying = planSignInOf(store(), profile) !== null;
      store().tx((t) => {
        if (!isStaying) return forgetAccount(t, profile);
        loginEnded(t, profile, { had: lastAccount(t, profile) !== null, now: o.clock.now() });
      });
    },
    models: o.models,
    room: () => null,
    training: {
      ask: 'Is the use of your chats for training switched off in your Claude account? Only you can see that setting.',
      where: 'It is a switch in the settings of claude.ai, among those for privacy.',
    },
  };
}
