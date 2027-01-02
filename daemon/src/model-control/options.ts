import type { PickerOption } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { QUIET } from '../engine/usage.ts';
import { ownerZone } from '../engine/zone.ts';
import type { ContextPolicy, ModelControl, ModelRef, PlanRuntime, Skipped } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { JUDGE } from '../runtime/declined.ts';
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
  const often = turnsDownOften(r, o.clock.now());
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
      label: `${ref.model}${signIn}${skipped === undefined ? '' : ` ${reasonOf(skipped)}${back}`}${often(ref)}`,
      ...(skipped === undefined
        ? {}
        : { not: { why: skipped.why, ...(until === undefined ? {} : { until }) } }),
    };
  });
}

/** A model that has turned down more than this share of its orders says so where models are chosen (rule 46). */
const OFTEN = 0.03;
const FEWEST = 30;
const DAYS = 30;
/** An order is a run in which the model was asked for a step. What memory or the judge asks beside it is none. */
function turnsDownOften(r: Reader, now: number): (ref: ModelRef) => string {
  const since = now - DAYS * 24 * 60 * 60_000;
  const key = (provider: unknown, model: unknown): string => JSON.stringify([provider, model]);
  const by = (sql: string, ...more: string[]): Map<string, number> =>
    new Map(
      r
        .prepare(sql)
        .all([since, ...more])
        .map((x) => [key(x['provider'], x['model']), Number(x['n'])]),
    );
  const declined = by(
    `SELECT json_extract(r.stand_ins, x.fullkey || '.ref.provider') AS provider,
       json_extract(r.stand_ins, x.fullkey || '.ref.model') AS model, count(DISTINCT r.id) AS n
     FROM runs r, json_each(r.stand_ins) x
     WHERE r.stand_ins IS NOT NULL AND json_extract(r.stand_ins, x.fullkey || '.declined') IS NOT NULL
       AND json_extract(r.stand_ins, x.fullkey || '.at') >= ?
     GROUP BY 1, 2`,
  );
  if (declined.size === 0) return () => '';
  const orders = by(
    `SELECT provider, model, count(DISTINCT run_id) AS n FROM usage
     WHERE created_at >= ? AND step_id NOT GLOB ? || '*' AND step_id NOT GLOB ? || '*'
     GROUP BY 1, 2`,
    ...[JUDGE, QUIET],
  );
  return ({ provider, model }) => {
    const [n, of] = [declined, orders].map((m) => m.get(key(provider, model)) ?? 0) as [number, number];
    return of >= FEWEST && n / of > OFTEN ? `, turned down ${n} of the last ${of} orders` : '';
  };
}

export const forCard = (all: readonly Option[]): PickerOption[] =>
  all.map(({ ref, label }) => ({ ref, label }));
