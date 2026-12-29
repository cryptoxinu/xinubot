import type { Json, JsonObject, ModelAllowRequest } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { currentLeave } from '../models/plan-work.ts';
import { signedInAt, NOT_HERE, isPaidFor, isPlanOffered, withPaid } from '../installation/payer.ts';
import { type Allowed, entryWith, entryWithout, givesTo } from '../models/entry.ts';
import type { ModelFacts } from '../models/facts.ts';
import { itemsInForce, signedItem } from '../policy/signed-items.ts';

/**
 * What the owner signs so that these spaces may use a sign-in, and those of `without` not any more: one entry for each,
 * whole, with what stands in it already. Empty: all of it is in force.
 */
export function allowItems(
  r: Reader,
  facts: ModelFacts,
  q: Omit<ModelAllowRequest, 'clientOpId'>,
  now: number,
  /** On the computer of another person: the account that the service reports, null when it does not say (R-248). */
  hosted?: { account: string | null },
): Json[] {
  const { profile, spaces, without = [], every, models = [], automatic } = q;
  const { trainsNot, trainsNotIn, noExtraUse, payer } = q;
  const wrong = (why: string, field: string): never => {
    throw new XinuError('invalid_argument', why, { field });
  };
  if (spaces.length === 0 && without.length === 0) wrong('it is for at least one space', 'spaces');
  if (without.some((s) => spaces.includes(s))) wrong('a space may use it or not', 'without');
  const p = facts.signIn(profile);
  if (p === null) throw new XinuError('not_found', 'there is no such sign-in');
  if ('fault' in p) return wrong(p.fault, 'profile');
  const offered = new Set(facts.all().flatMap((k) => (k.ref.profile === profile ? [k.ref.model] : [])));
  const stray = models.find((m) => !offered.has(m));
  if (stray !== undefined) wrong(`this sign-in does not offer ${stray}`, 'models');
  if (automatic !== undefined && models.length === 0) wrong('the models for Automatic are named', 'models');
  if (every === false && models.length === 0) wrong('without every model, at least one is named', 'models');
  if (noExtraUse === true && p.kind !== 'plan_login') wrong('only a plan has extra use', 'noExtraUse');
  if (trainsNotIn !== undefined && (trainsNot !== undefined || p.kind === 'plan_login'))
    wrong(
      'what is said of training is for all of it or for some spaces, and of a plan for all',
      'trainsNotIn',
    );
  if (trainsNotIn?.some((s) => !spaces.includes(s)) === true)
    wrong('what is said of training is for a space that may use it', 'trainsNotIn');
  const allowed: Allowed = {
    models,
    ...(every === undefined ? {} : { every }),
    ...(automatic === undefined ? {} : { automatic }),
    ...(trainsNot === undefined ? {} : { trainsNot }),
    ...(noExtraUse === true ? { noExtraUseAt: now } : {}),
  };
  const signedAt = (space: string) => signedItem(r, 'provider_entry', `${space}/${p.provider}`);
  if (payer !== undefined && hosted === undefined) wrong('on your own computer nobody else pays', 'payer');
  if (hosted !== undefined && p.kind === 'plan_login' && !isPlanOffered(p.runtime) && spaces.length > 0)
    throw new XinuError('unsupported', NOT_HERE);
  const lacks = (space: string): boolean => !isPaidFor(r, signedAt(space), profile);
  if (hosted !== undefined && payer === undefined && spaces.some(lacks))
    wrong('say whether this account is yours, and who pays for it', 'payer');
  const uses = (space: string): boolean => givesTo(signedAt(space), space, profile);
  // What is paid beside a plan is said of the account, so the word counts in every space, with what it says of training.
  const others = noExtraUse === true ? spacesOf(r, p.provider).filter(uses) : [];
  const told: Allowed = {
    models: [],
    ...(trainsNot === undefined ? {} : { trainsNot }),
    ...(noExtraUse === true ? { noExtraUseAt: now } : {}),
  };
  const entries = new Map<string, JsonObject>([
    ...others.map((space) => [space, entryWith(signedAt(space), p, space, told)] as const),
    ...spaces.map((space) => {
      const said = trainsNotIn === undefined ? {} : { trainsNot: trainsNotIn.includes(space) };
      const entry = entryWith(signedAt(space), p, space, { ...allowed, ...said });
      if (hosted === undefined || payer === undefined) return [space, entry] as const;
      const { account } = hosted;
      return [space, withPaid(entry, profile, { by: payer, account, at: now })] as const;
    }),
    ...without.filter(uses).map((space) => [space, entryWithout(signedAt(space) as JsonObject, p)] as const),
  ]);
  if (q.planTurns !== undefined) {
    if (hosted !== undefined || p.kind !== 'plan_login')
      return wrong('Only a plan on your own computer can do this.', 'planTurns');
    const space = spaces[0] ?? without[0];
    if (space === undefined || !entries.has(space) || (q.planTurns > 0 && spaces.length === 0))
      return wrong('Choose a space for this plan.', 'spaces');
    const planLeave = {
      at: now,
      account: profile,
      runtime: p.runtime,
      rev: p.rev,
      since: signedInAt(r, profile),
      previous: currentLeave(r, profile).id,
      turns: q.planTurns,
    };
    entries.set(space, { ...entries.get(space), planLeave });
  }
  return [...entries].flatMap(([space, value]): Json[] => {
    const before = signedAt(space);
    const isSame = before !== undefined && canonicalJson(before as Json) === canonicalJson(value);
    return isSame ? [] : [{ kind: 'provider_entry', key: `${space}/${p.provider}`, value }];
  });
}

/** The spaces that have an entry for this slug. */
const spacesOf = (r: Reader, slug: string): string[] =>
  itemsInForce(r, 'provider_entry').flatMap(({ key }) =>
    key.endsWith(`/${slug}`) ? [key.slice(0, -slug.length - 1)] : [],
  );
