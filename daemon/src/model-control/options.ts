import type { PickerOption } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import type { ContextPolicy, ModelControl, ModelRef, PlanRuntime, Skipped } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { reasonOf, sameModel, signInNames, timeWords } from './labels.ts';
import type { Role } from './types.ts';

/** A model that can be chosen in a space. */
export interface Option {
  /** With the sign-in only where several offer the same model. */
  ref: ModelRef;
  label: string;
  /** Why it could not be used at this moment. It can be chosen all the same. */
  not?: { why: Skipped['why']; until?: number };
  seesPictures: boolean;
  /** The program of its plan, if it is one. */
  runtime?: PlanRuntime;
}

/** All that this space may use for a role, in the order of the owner's sign-ins. */
export function optionsFor(
  r: Reader,
  o: { clock: Clock; control: ModelControl },
  role: Role,
  policy: ContextPolicy,
): Option[] {
  const names = signInNames(r);
  const all = o.control.profiles().flatMap((p) =>
    o.control.models(p.profile).flatMap((m) => {
      const seesPictures = m.capabilities.includes('images');
      if (role === 'vision' && !seesPictures) return [];
      const ref = { provider: p.provider, model: m.model, profile: p.profile };
      const skipped = o.control.choices([ref], policy)[0]?.skipped;
      if (skipped?.why === 'policy') return [];
      return [{ ref, seesPictures, ...(p.runtime === undefined ? {} : { runtime: p.runtime }), skipped }];
    }),
  );
  return all.map(({ ref, skipped, ...facts }): Option => {
    const isOneOfSeveral = all.some((x) => x.ref !== ref && sameModel(x.ref, ref));
    const { profile, ...model } = ref;
    const signIn = isOneOfSeveral ? ` (${names.get(profile) ?? profile})` : '';
    const until = skipped?.until;
    const back = until === undefined ? '' : `, back ${timeWords(until, o.clock.now(), ownerZone(r))}`;
    return {
      ...facts,
      ref: isOneOfSeveral ? ref : model,
      label: `${ref.model}${signIn}${skipped === undefined ? '' : ` ${reasonOf(skipped)}${back}`}`,
      ...(skipped === undefined
        ? {}
        : { not: { why: skipped.why, ...(until === undefined ? {} : { until }) } }),
    };
  });
}
export const forCard = (all: readonly Option[]): PickerOption[] =>
  all.map(({ ref, label }) => ({ ref, label }));
