import { ASK_FIRST } from './access-items.ts';
import { choicesAbove, sendChoice } from './access.ts';
import type { Condition } from './asks.ts';
import { audienceOfSend } from './audience.ts';
import type { Case } from './case.ts';
import { isKnown } from './correspondents.ts';
import { changesFiles, claimsOwn } from './free-list.ts';
import { accessManifest } from './registries.ts';
import type { Audience, RecipientKind } from './types.ts';

/**
 * What a signed "send" for a kind meets at step 4, for people of that kind. Nothing else of step 4 is touched (R-163). An
 * event with other people is not among them: only a permission that names those people answers that (R-608).
 */
const MET: readonly Condition[] = ['first_contact', 'several_people', 'text', 'group'];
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
  /** The owner's own thing. `asks`: one that cannot be undone (R-535). */
  | { goes: 'own'; asks?: 'not_kept' }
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
  const own = isOwn(c);
  if (!digests.every((digest) => digest !== null && covers(c, digest))) return null;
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

/** An effect on a thing of the owner's own that nobody else sees. */
export const isOwn = ({ a, sends, recipients }: Case): boolean =>
  !sends &&
  recipients.length === 0 &&
  a.audience === undefined &&
  claimsOwn(a) &&
  a.store?.access === 'only_owner';
const covers = (c: Case, digest: string): boolean =>
  accessManifest()?.covers(digest, c.a.tool, c.a.operation, isOwn(c) ? 'own' : 'others') === true;

/**
 * Whether full access is on, for a list in which this operation was not yet, or did less. The page says that what is new
 * asks, so it does, also where the mode of the bot would not (L53, rule 4).
 */
export function isNewSinceSigned(c: Case): boolean {
  const current = accessManifest()?.current().digest;
  if (current === undefined || !covers(c, current)) return false;
  return choicesAbove(c.t, c.run).some((x) => x !== null && x !== ASK_FIRST && !covers(c, x.manifest));
}

/** What a bot does to files, or puts into a Trash, is unasked only where it can be undone. */
const asksStill = (a: Case['a']): { asks?: 'not_kept' } =>
  (!changesFiles(a) && a.trashes === undefined) || a.keepsEarlier === true ? {} : { asks: 'not_kept' };

/**
 * It goes to a Trash out of which nobody can promise it back, as that of a mail server that need not say where the mail
 * went. Only a yes to that one move answers it: no mode and no permission does. What goes there of files is judged as files.
 */
export const mayNotComeBack = ({ a, external }: Case): boolean =>
  external && a.trashes !== undefined && !changesFiles(a) && a.keepsEarlier !== true;

/**
 * A file that something starts, or takes orders from, without the owner. Only a yes to that one change lets it stand
 * there: no mode, no full access and no permission for the folder does (R-580).
 */
export const startsByItself = ({ a, external }: Case): boolean =>
  external && changesFiles(a) && a.starts === 'itself';

/**
 * A change of a file whose tool does not say that it stays with the owner, as with a formula that hands values to a
 * service. It asks each time, too, and only a yes to that one change answers it.
 */
export const leavesOwner = ({ a, external }: Case): boolean =>
  external && changesFiles(a) && a.reach !== 'own';

const COMMANDS = 'shell';

/** Rows that go or change places in a sheet at a service. Only a yes to that one change answers it, too (L45c, rule 31). */
export const movesRows = ({ a, external }: Case): boolean =>
  external && a.target['online'] === true && a.asksEachTime === true;

/** A file where the owner has opened no folder for writing. Their word for this one act opens that one place. */
export const goesUnopened = ({ a, external }: Case): boolean =>
  external && a.tool !== COMMANDS && a.target['online'] !== true && a.asksEachTime === true;

/** A command that runs a script from outside, which the owner reads on the card. It stays in here, and asks all the same. */
export const runsBrought = ({ a }: Case): boolean => a.tool === COMMANDS && a.asksEachTime === true;

/**
 * A picture by a model that nobody can say the owner asked for: words from outside may have. It costs money, so only a yes to
 * that one picture answers it (X57).
 */
export const isUnaskedPicture = ({ a, external }: Case): boolean => external && a.tool === 'picture';

/** Whether the owner's choice for these kinds has answered this reason of step 4. That of a group speaks of a group. */
export function isMet(answer: AccessAnswer | null, ruleId: string): boolean {
  if (answer === null || !('kinds' in answer) || !MET_RULES.has(ruleId)) return false;
  return ruleId !== 'floor.group' || answer.kinds.includes('group');
}
