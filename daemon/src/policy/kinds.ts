import { ASK_FIRST } from './access-items.ts';
import { choicesAbove, sendChoice } from './access.ts';
import type { Condition } from './asks.ts';
import { audienceOfSend } from './audience.ts';
import type { Case } from './case.ts';
import { isKnown } from './correspondents.ts';
import { FILES, claimsOwn } from './free-list.ts';
import { accessManifest } from './registries.ts';
import type { Audience, RecipientKind } from './types.ts';

/** What a signed "send" for a kind meets at step 4, for people of that kind. Nothing else of step 4 is touched (R-163). */
const MET: readonly Condition[] = ['first_contact', 'several_people', 'invitation', 'text', 'group'];
const MET_RULES: ReadonlySet<string> = new Set(MET.map((c) => `floor.${c}`));

/**
 * The kinds that this effect reaches, each of its people judged. A group, the public and a site stand for themselves,
 * whoever is in them. Null: nobody says whom it reaches.
 */
export function kindsOf(c: Case): RecipientKind[] | null {
  const audience = c.a.audience ?? (c.sends ? audienceOfSend(c.send, c.recipients) : undefined);
  if (audience === undefined) return isSharedStore(c) ? ['group'] : null;
  const whole: RecipientKind[] = [
    ...(audience.group || isSharedStore(c) ? (['group'] as const) : []),
    ...(audience.public ? (['public'] as const) : []),
    ...(audience.site === undefined ? [] : (['site'] as const)),
  ];
  if (whole.length > 0) return whole;
  // Whoever is in the target counts too, also where the connector leaves them out.
  const people = [...audience.recipients, ...c.recipients];
  return people.length === 0 ? null : [...new Set(people.map((p) => kindOf(c, audience, p)))];
}
const isSharedStore = ({ a }: Case): boolean => a.store !== undefined && a.store.access !== 'only_owner';

function kindOf(c: Case, { author }: Audience, p: { account: string; handle: string }): RecipientKind {
  if (isKnown(c.t, p.account, p.handle)) return 'known';
  return author?.verified === true && author.handle === p.handle ? 'wrote_first' : 'new';
}

export type AccessAnswer =
  /** The owner's own thing. `asks`: one that cannot be undone, or that makes something run by itself (R-535). */
  | { goes: 'own'; asks?: 'not_kept' | 'starts' }
  /** Every one of these goes out unshown. */
  | { goes: 'send'; kinds: RecipientKind[] }
  /** The owner wants to see it first, because of this kind, the check of the draft, or a text that needs its term. */
  | { goes: 'show'; because: `kind.${RecipientKind}` | 'draft' }
  | { goes: 'show'; because: 'text'; kinds: RecipientKind[] };

/** What full access says of this effect, or null when it says nothing: it is off, or was not signed for this operation. */
export function accessOf(c: Case): AccessAnswer | null {
  const { a, run, t } = c;
  if (!c.external || run.mode === 'read_only') return null;
  const digests = choicesAbove(t, run).map((x) => (x === null || x === ASK_FIRST ? null : x.manifest));
  const isOwn = !c.sends && c.recipients.length === 0 && a.audience === undefined && claimsOwn(a);
  const own = isOwn && a.store?.access === 'only_owner';
  const covers = (digest: string | null): boolean =>
    digest !== null && accessManifest()?.covers(digest, a.tool, a.operation, own ? 'own' : 'others') === true;
  if (!digests.every(covers)) return null;
  if (own) return { goes: 'own', ...asksStill(a) };
  const kinds = kindsOf(c);
  if (kinds === null) return null;
  const shown = kinds.find((k) => sendChoice(t, k) === 'show');
  if (shown !== undefined) return { goes: 'show', because: `kind.${shown}` };
  // Its helper checks the exact person with keys of its own, so only a term goes unasked (R-163, point 6).
  if (c.send?.channel === 'text' || c.where.kind === 'apple_messages')
    return { goes: 'show', because: 'text', kinds };
  if (c.sends && a.draftHolds !== true) return { goes: 'show', because: 'draft' };
  return { goes: 'send', kinds };
}

/** What a bot does to files is unasked only where it can be undone and nothing starts by it. */
function asksStill(a: Case['a']): { asks?: 'not_kept' | 'starts' } {
  if (a.tool !== FILES) return {};
  if (a.starts === 'itself') return { asks: 'starts' };
  return a.keepsEarlier === true ? {} : { asks: 'not_kept' };
}

/** Whether the owner's choice for these kinds has answered this reason of step 4. That of a group speaks of a group. */
export function isMet(answer: AccessAnswer | null, ruleId: string): boolean {
  if (answer === null || !('kinds' in answer) || !MET_RULES.has(ruleId)) return false;
  return ruleId !== 'floor.group' || answer.kinds.includes('group');
}
