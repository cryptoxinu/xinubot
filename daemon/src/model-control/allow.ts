import type { Json, ModelAllowRequest } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { type Allowed, entryWith } from '../models/entry.ts';
import type { ModelFacts } from '../models/facts.ts';
import { signedItem } from '../policy/signed-items.ts';

/**
 * What the owner signs so that these spaces may use a sign-in: one entry for each, whole, with what stands in it already.
 * Empty: all of it is in force.
 */
export function allowItems(
  r: Reader,
  facts: ModelFacts,
  q: Omit<ModelAllowRequest, 'clientOpId'>,
  now: number,
): Json[] {
  const { profile, spaces, every, models = [], automatic, trainsNot, noExtraUse } = q;
  const wrong = (why: string, field: string): never => {
    throw new XinuError('invalid_argument', why, { field });
  };
  if (spaces.length === 0) wrong('it is for at least one space', 'spaces');
  const p = facts.signIn(profile);
  if (p === null) throw new XinuError('not_found', 'there is no such sign-in');
  if ('fault' in p) return wrong(p.fault, 'profile');
  const offered = new Set(facts.all().flatMap((k) => (k.ref.profile === profile ? [k.ref.model] : [])));
  const stray = models.find((m) => !offered.has(m));
  if (stray !== undefined) wrong(`this sign-in does not offer ${stray}`, 'models');
  if (automatic !== undefined && models.length === 0) wrong('the models for Automatic are named', 'models');
  if (every === false && models.length === 0) wrong('without every model, at least one is named', 'models');
  if (noExtraUse === true && p.kind !== 'plan_login') wrong('only a plan has extra use', 'noExtraUse');
  const allowed: Allowed = {
    models,
    ...(every === undefined ? {} : { every }),
    ...(automatic === undefined ? {} : { automatic }),
    ...(trainsNot === undefined ? {} : { trainsNot }),
    ...(noExtraUse === true ? { noExtraUseAt: now } : {}),
  };
  return [...new Set(spaces)].flatMap((space): Json[] => {
    const key = `${space}/${p.provider}`;
    const before = signedItem(r, 'provider_entry', key);
    const value = entryWith(before, p, space, allowed);
    const isSame = before !== undefined && canonicalJson(before as Json) === canonicalJson(value);
    return isSame ? [] : [{ kind: 'provider_entry', key, value }];
  });
}
