import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import type { ModelRef } from '../models/types.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { NONE } from '../tools/labels.ts';
import { NOTHING_SAID } from './ask.ts';
import { type Candidate, decide } from './automatic.ts';
import { type FactsParts, candidatesOf, gather } from './automatic-facts.ts';
import { outWords, shownName } from './automatic-words.ts';
import { sameModel, sameRef } from './labels.ts';
import type { Where } from './types.ts';

/** A model of another company than the one that has answered, or the one sentence that says why there is none. */
export type OtherMaker =
  | {
      ok: true;
      /** Those that may be asked, in order. None is of the first company. */
      chain: ModelRef[];
      name: string;
      /** What this work has left: no more than that may be asked for. */
      leftMicro: number;
    }
  | { ok: false; why: string };

const NOBODY = 'No other model can be asked here now.';

/**
 * Who gives a second opinion (R-591): inside the bounds of Automatic and what the space may use, and as able as the
 * first. Text from outside does not keep it with the first company, as the owner has asked for another one. `wanted`:
 * the most that it may cost.
 */
export function otherMaker(
  r: Reader,
  o: FactsParts,
  w: Where,
  { first, wanted }: { first: ModelRef; wanted: number },
): OtherMaker {
  const [control, facts] = [o.control(), o.facts()];
  const seen = gather(r, o, 'talk', w);
  if (control === null || facts === null || seen === null) return { ok: false, why: NOBODY };
  const { known, bounds } = seen;
  const kind = known.find((k) => sameRef(k.ref, first)) ?? known.find((k) => sameModel(k.ref, first));
  const vendor = kind?.vendor ?? (first.profile === undefined ? null : facts.vendorOf(first.profile));
  // A provider slug alone cannot rule out another sign-in of the same maker.
  if (vendor === null) return { ok: false, why: NOBODY };
  const leftMicro = Math.min(wanted, seen.facts.leftMicro ?? wanted);
  if (!(leftMicro > 0)) return { ok: false, why: 'There is no money left for a second opinion.' };
  const isOther = (c: Candidate): boolean => c.vendor !== vendor.id && c.ref.provider !== first.provider;
  const others = seen.candidates.filter(isOther);
  if (others.length === 0) {
    // What this talk holds is in the way only where the same space could ask somebody about anything else.
    const free = candidatesOf(r, {
      ...{ control, facts, known, bounds, policy: contextPolicy(NONE, w.space), space: w.space },
      ...{ mayUsePlans: true, wantsPictures: false, now: seen.facts.now },
    });
    return {
      ok: false,
      why: free.some(isOther)
        ? 'What this talk holds may not go to another company, so nobody else was asked.'
        : `Only models of ${vendor.name} can be used here, so there is nobody else to ask.`,
    };
  }
  const able = others.filter((c) => !c.isPlan);
  const [plan] = others;
  if (able.length === 0 && plan !== undefined) {
    const name = shownName(known, plan.ref);
    return {
      ok: false,
      why: `The only other company here is there through a plan, which cannot be asked beside the talk. Say “use ${name} for this” and ask your question again.`,
    };
  }
  const open = able.filter((c) => c.out === null);
  const [held] = able;
  if (open.length === 0 && held?.out != null) {
    const words = outWords(held.out, { now: seen.facts.now, zone: ownerZone(r) });
    return { ok: false, why: `${shownName(known, held.ref)} ${words}, so there is no second opinion now.` };
  }
  const isStrong = kind?.strength === 'strong' || kind?.strength === 'top';
  // An optional second answer can wait when Automatic would otherwise relax its spending preference.
  const hasOrdinary = open.some((c) => c.strength !== 'top');
  const pool = open.filter((c) =>
    seen.facts.isCareful ? c.strength === 'small' : !hasOrdinary || c.strength !== 'top',
  );
  const found = decide(
    {
      ...{ kind: 'talk', now: seen.facts.now, isCareful: seen.facts.isCareful, isTainted: false },
      ...{ ask: { ...NOTHING_SAID, size: isStrong ? 'hard' : 'plain' }, last: null, leftMicro },
    },
    pool,
    null,
  );
  const [chosen] = found?.chain ?? [];
  if (found === null || chosen === undefined) return { ok: false, why: NOBODY };
  return { ok: true, chain: found.chain, name: shownName(known, chosen), leftMicro };
}
