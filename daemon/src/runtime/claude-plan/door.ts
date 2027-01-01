import { endPlanLeavesIn } from '../plan-leaves.ts';
/** The Claude plan at the owner's page of the sign-ins (R-563, R-579). */
import { noteSignIn } from '../../installation/payer.ts';
import type { PlanDoor } from '../../models/plan-door.ts';
import { forgetRefusals } from '../../models/plan-refusals.ts';
import { needsSignIn, signedInAgain } from '../../models/profiles.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { PlanLogins } from '../plan-logins.ts';
import { digested, lapseBilling, lastAccount, rememberAccount } from './billing.ts';
import type { PlanHolds } from './holds.ts';
import type { Installer } from './installer.ts';
import { forgetKnown, knownOf, noteEnd, timeIn } from './known.ts';
import { closeSignInCards } from './sign-in-cards.ts';
import type { ClaudeSignIn, Who } from './sign-in.ts';

export interface ClaudeDoorParts {
  store: () => Store;
  /** Under which slug a sign-in is billed. */
  provider: (profile: string) => string;
  holds: PlanHolds;
  installer: Pick<Installer, 'step' | 'start'>;
  isReady: () => boolean;
  signIn: ClaudeSignIn;
  logins: Pick<PlanLogins, 'stop' | 'signOut' | 'forget' | 'isLeaving'>;
}

export function claudeDoor(o: ClaudeDoorParts): PlanDoor {
  const { store, holds, installer, signIn, logins } = o;
  return {
    runtime: 'claude',
    program: () => installer.step(o.isReady()),
    install: () => installer.start(),
    signIn: (profile) => {
      if (logins.isLeaving(profile)) return { step: 'signed_out', isLeaving: true };
      const now = signIn.state(profile);
      if (now !== null) return now;
      const since = holds.signInLostSince({ provider: o.provider(profile), profile });
      if (since !== null) return { step: 'lost', since };
      const seen = store().readTx((r) =>
        needsSignIn(r, profile) ? null : { who: lastAccount(r, profile), ends: knownOf(r, profile).ends },
      );
      if (seen === null || seen.who === null) return { step: 'signed_out' };
      const { who, ends } = seen;
      return {
        step: 'signed_in',
        ...(who.shown === undefined ? {} : { email: who.shown }),
        ...(ends === undefined ? {} : { endsAt: ends.at, endsSaidAt: ends.saidAt }),
      };
    },
    start: (profile) => signIn.start(profile),
    code: (profile, code) => signIn.code(profile, code),
    cancel: (profile) => signIn.cancel(profile),
    stop: (profile) => logins.stop(profile),
    signOut: (profile) => logins.signOut(profile),
    forget: (profile) => logins.forget(profile),
    removeBy: 'open claude.ai/settings/claude-code and take away what is listed there.',
    // Its models stand in the dated list: the program names none before a talk.
    models: () => [],
    room: (profile) => store().readTx((r) => knownOf(r, profile).room ?? null),
    account: (profile) => store().readTx((r) => lastAccount(r, profile)?.email ?? null),
    training: {
      ask: 'The use of my chats for training is off in my Claude account',
      where: 'It is a switch in the settings of claude.ai, among those for privacy. Only you can see it.',
    },
    unasked:
      "Anthropic's terms bar automated access unless it expressly allows it, and it has not said so for a scheduler like this one. It could limit or close your Claude account. An API key has no such doubt.",
  };
}

/**
 * Keeps who has signed in. When it is somebody else than before, what the owner signed of the bill was said of another
 * account, so it has to be signed anew (LN-4).
 */
export function signedInAs(
  o: Pick<ClaudeDoorParts, 'store' | 'provider'> & {
    clock: Clock;
    holds: Pick<PlanHolds, 'signInOk' | 'heardSignIn'>;
  },
  profile: string,
  { wasThere, ends, ...who }: Who & { wasThere: boolean },
): void {
  const now = o.clock.now();
  o.store().tx((t) => {
    const before = lastAccount(t, profile);
    // Whoever came in at the page and is not named can be anybody. Only one who was there all the time is the same.
    const isSame = who.email === undefined ? wasThere : before?.email === digested(t, who).email;
    const isOther = before !== null && !isSame && !(wasThere && before.email === undefined);
    // A billing statement may rely on an uninterrupted login. Background access also
    // requires positive evidence of the same account when a sign-in is restored.
    if (before === null || who.email === undefined || !isSame)
      endPlanLeavesIn(t, { account: profile, now, by: 'sign_in' });
    if (isOther) lapseBilling(t, profile, now);
    signedInAgain(t, profile);
    // Another account has another bill, also when it came in at the program itself.
    if (!wasThere || isOther) noteSignIn(t, profile, now);
    forgetRefusals(t, profile);
    closeSignInCards(t, profile);
    rememberAccount(t, profile, who, now, isOther ? null : before);
    // Another account has another allowance, and every new sign-in another end.
    if (isOther) forgetKnown(t, profile);
    noteEnd(t, profile, timeIn(ends, now), now);
  });
  const key = { provider: o.provider(profile), profile };
  o.holds.signInOk(key, wasThere ? o.holds.heardSignIn(key) : undefined);
}
