/** The Claude plan at the owner's page of the sign-ins (R-563, R-579). */
import { type PlanDoor, maskedAddress } from '../../models/plan-door.ts';
import { needsSignIn, signedInAgain } from '../../models/profiles.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { PlanLogins } from '../plan-logins.ts';
import { lapseBilling, lastAccount, rememberAccount } from './billing.ts';
import type { PlanHolds } from './holds.ts';
import type { Installer } from './installer.ts';
import type { ClaudeSignIn, Who } from './sign-in.ts';

export interface ClaudeDoorParts {
  store: () => Store;
  /** Under which slug a sign-in is billed. */
  provider: (profile: string) => string;
  holds: PlanHolds;
  installer: Pick<Installer, 'step' | 'start'>;
  isReady: () => boolean;
  signIn: ClaudeSignIn;
  logins: Pick<PlanLogins, 'signOut'>;
}

export function claudeDoor(o: ClaudeDoorParts): PlanDoor {
  const { store, holds, installer, signIn, logins } = o;
  return {
    runtime: 'claude',
    program: () => installer.step(o.isReady()),
    install: () => installer.start(),
    signIn: (profile) => {
      const now = signIn.state(profile);
      if (now !== null) return now;
      const since = holds.signInLostSince({ provider: o.provider(profile), profile });
      if (since !== null) return { step: 'lost', since };
      const seen = store().readTx((r) => (needsSignIn(r, profile) ? null : lastAccount(r, profile)));
      if (seen === null) return { step: 'signed_out' };
      return {
        step: 'signed_in',
        ...(seen.email === undefined ? {} : { email: maskedAddress(seen.email) }),
      };
    },
    start: (profile) => signIn.start(profile),
    code: (profile, code) => signIn.code(profile, code),
    cancel: (profile) => signIn.cancel(profile),
    signOut: (profile) => logins.signOut(profile),
    // Its models stand in the dated list: the program names none before a talk.
    models: () => [],
    room: () => null,
    training: {
      ask: 'Is the use of your chats for training switched off in your Claude account? Only you can see that setting.',
      where: 'It is a switch in the settings of claude.ai, among those for privacy.',
    },
  };
}

/**
 * Keeps who has signed in. When it is somebody else than before, what the owner signed of the bill was said of another
 * account, so it has to be signed anew (LN-4).
 */
export function signedInAs(
  o: Pick<ClaudeDoorParts, 'store' | 'provider' | 'holds'> & { clock: Clock },
  profile: string,
  who: Who,
): void {
  const now = o.clock.now();
  o.store().tx((t) => {
    const before = lastAccount(t, profile);
    const isOther = before?.email !== undefined && who.email !== undefined && before.email !== who.email;
    if (isOther) lapseBilling(t, profile, now);
    signedInAgain(t, profile);
    rememberAccount(t, profile, isOther ? who : { ...before, ...who }, now);
  });
  o.holds.signInOk({ provider: o.provider(profile), profile });
}
