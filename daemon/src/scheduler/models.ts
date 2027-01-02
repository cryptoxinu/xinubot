import { originOf } from '../engine/origin.ts';
import type { ModelRef } from '../models/types.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { NONE } from '../tools/labels.ts';
import type { Automation } from './automation.ts';
import type { Parts } from './parts.ts';
import { causeOf } from './registries.ts';

/** Why a model does not come back by itself: nobody has it, its sign-in is gone, or the space may not use it. */
const GONE = new Set(['model', 'policy']);

/** The models that were chosen for this one, when none of them is there any more. One that only rests is not gone. */
export function lostModels(
  p: Pick<Parts, 'modelControl'>,
  a: Pick<Automation, 'models' | 'delivery' | 'trigger'>,
): ModelRef[] {
  const control = p.modelControl();
  const { models = [] } = a;
  if (control === null || models.length === 0) return [];
  // The owner can name a plan before signing a leave for this routine. Only the leave lets a run use it (R-637).
  const own = originOf(causeOf(a.trigger)) === 'owner';
  const profiles = control.profiles().filter((x) => own || x.kind === 'endpoint');
  const policy = contextPolicy(NONE, a.delivery.space);
  const isLost = (model: ModelRef): boolean =>
    control
      .choices([model], policy)
      .every(
        ({ ref, skipped }) =>
          (skipped !== undefined && GONE.has(skipped.why)) ||
          !profiles.some((x) => x.provider === ref.provider && x.profile === ref.profile),
      );
  return models.every(isLost) ? models : [];
}
