import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { AllowedChain, ModelControl, ModelRef } from '../models/types.ts';
import type { Store } from '../store/index.ts';
import type { LabelStore } from '../tools/types.ts';
import { declinedBefore, declinedHere, declinesOf, isSameModel } from './declined.ts';
import { checked, contextPolicy } from './provider-check.ts';

interface Parts {
  store: () => Store;
  labels: LabelStore;
  allowed: () => AllowedChain;
  control: () => ModelControl | null;
  chosenAt: (r: Reader, run: Run) => number;
}

/**
 * Whether the program of a plan is not asked in this run, as its model has turned an order down (L42e, rule 44). The
 * native lane keeps the same rules for the models that it asks itself: one that turned this order down is not asked again,
 * also after a crash, and one that turned another down in this talk only when nobody else can be asked now.
 */
export function isPassedOver(p: Parts, run: Run, ref: ModelRef, chain: readonly ModelRef[]): boolean {
  const { here, before, touchy } = p.store().readTx((r) => ({
    here: declinesOf(r, run.id).map((d) => d.ref),
    before: declinedBefore(r, run),
    touchy: declinedHere(r, run, p.chosenAt(r, run)),
  }));
  const among = (refs: readonly ModelRef[], x: ModelRef): boolean => refs.some((d) => isSameModel(d, x));
  // Once somebody has turned it down in this run, what follows is up to the native lane.
  if (here.length > 0 || among(before, ref)) return true;
  if (!among(touchy, ref)) return false;
  const control = p.control();
  const policy = contextPolicy(p.labels.read(run.threadId).labels, run.space);
  const others = chain.filter((x) => !among([ref, ...before], x));
  const open = control?.choices(checked(p.allowed(), others, policy).chain, policy) ?? [];
  return open.some((c) => c.skipped === undefined && control?.runtimeOf(c.ref) === null);
}
