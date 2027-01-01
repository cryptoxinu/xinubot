import type { Host } from '../../src/host.ts';
import type { ModelChoice } from '../../src/model-control/module.ts';
import type { Resolved, Role } from '../../src/model-control/types.ts';
import type { ModelRef } from '../../src/models/types.ts';
import { BACKGROUND, MAIN, profileOf } from './loop-lab.ts';

/**
 * In the place of the part that chooses models: `main` talks and `background` works behind it. While `isNamed` says so the
 * owner has named `main` for the message that is answered (R-736).
 */
export function choosesMain(h: Pick<Host, 'provide'>, isNamed: () => boolean): void {
  const refOf = ({ provider, model }: ModelRef): ModelRef => ({
    ...{ provider, model, profile: profileOf(provider) },
  });
  const resolve = (role: Role): Resolved => {
    const ref = refOf(role === 'background' ? BACKGROUND : MAIN);
    const isOfMessage = role === 'talk' && isNamed();
    return {
      ...{ outcome: 'ok', chain: [ref], chosen: [ref], now: ref, skipped: [], mode: 'fixed', why: '' },
      role: role === 'background' ? role : 'talk',
      from: isOfMessage ? 'message' : 'set_up',
      ...(isOfMessage ? { isNamed: true as const } : {}),
    };
  };
  h.provide('modelChoice', {
    ...{
      resolve,
      mayAsk: () => true,
      mayWork: () => true,
      isKept: () => false,
      isForOne: () => false,
      isNamed: () => false,
      chosenAt: () => 0,
    },
    ...{ answered: () => undefined, turnedDown: () => undefined, nameOf: (ref: ModelRef) => ref.model },
    answeredBy: ({ ref }: { ref: ModelRef }) => ({ ...refOf(ref), name: ref.model }),
  } as unknown as ModelChoice);
}
