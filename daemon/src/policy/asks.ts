/**
 * Why an action needs the owner's signature, each reason on one of two lists (R-154): what a term signed beforehand may
 * cover, and what only a signature on the exact action meets. Until terms exist (L42c) both are asked for each time.
 */
export const CONDITIONS = [
  ...(['automation', 'package', 'first_contact', 'several_people', 'group', 'invitation', 'text'] as const),
  ...(['same_text', 'desktop_commit', 'bulk_trash', 'bulk_move', 'errand', 'new_bot'] as const),
  /** A calendar that others can see, or of which nobody knows who sees it. */
  ...(['shared_calendar'] as const),
] as const;
export const SIGNATURE_REASONS = [
  'text_signature',
  ...(['always_ask', 'crossing', 'earlier_copy', 'lint_failed_twice', 'permanent_delete'] as const),
  /** A reply that does not go to exactly the people of its conversation (L13b). */
  ...(['other_people'] as const),
  /** Of a calendar (R-608): no permission and no mode answers any of these. */
  ...(['answers_invitation', 'whole_series', 'many_events', 'no_way_back'] as const),
  ...(['hidden_text', 'hidden_people', 'books_room', 'second_one'] as const),
  /** Of a mail (R-632). */
  ...(['leaves_list'] as const),
  /** Of the owner's logins at sites: one more place where they sign in for a bot, and the end of one (R-713). */
  ...(['new_site', 'ends_login'] as const),
  /** Of a message in Telegram, and of one there that tells of somebody's health or money (R-713). */
  ...(['telegram', 'health_or_money'] as const),
  /** The text says that a program or an assistant writes it (R-547). */
  ...(['speaks_of_itself'] as const),
  /** What opens a way into the home, or lets something heat there (R-477). */
  ...(['house_guarded'] as const),
  /** `unknown`: a rule that failed, or a name nobody knows. */
  ...(['credential_release', 'install', 'more_authority', 'money', 'sensitive', 'unknown'] as const),
] as const;
export type Condition = (typeof CONDITIONS)[number];
export type SignatureReason = (typeof SIGNATURE_REASONS)[number];
export type Ask = { list: 'term'; condition: Condition } | { list: 'signature'; reason: SignatureReason };

export const term = (condition: Condition): Ask => ({ list: 'term', condition });
export const signature = (reason: SignatureReason): Ask => ({ list: 'signature', reason });

/** The rule ids whose name is not that of their reason. Stored decisions and the audit log keep them. */
const OLDER_IDS: ReadonlyMap<string, Ask> = new Map([
  ['floor.automation_change', term('automation')],
  ['floor.enable_script', term('automation')],
  ['floor.crosses_spaces', signature('crossing')],
  ['floor.install_extension', signature('install')],
  // The owner had said yes, and it is not the same any more.
  ['late.changed', signature('always_ask')],
  // Before it was split.
  ['floor.bulk_or_permanent_delete', signature('permanent_delete')],
]);
const PREFIX = 'floor.';
/** Of a rule that the owner gave for a kind of work. Behind it stand ids and digests. */
export const WORK = 'work.';
/** In the place of the rule in such an id: the owner's order has another step first. Nothing forbids the call as such. */
export const FIRST = 'first';
export const isTooEarly = (ruleId: string): boolean =>
  ruleId.startsWith(WORK) && ruleId.split('.')[2] === FIRST;

/** Nothing lifts it, so the model is told not to look for another way. */
export const workRefusal = (said?: { rule: string } | { sentence: string } | null): string =>
  said != null && 'sentence' in said ? said.sentence : refusedBy(said?.rule);
const refusedBy = (rule?: string): string =>
  `${rule === undefined ? 'a rule of the owner for this work forbids it' : `the owner's rule for this work forbids it: "${rule}"`}. Do not try it another way. Go on without it and say in the result what was left out`;

const isCondition = (v: unknown): v is Condition => (CONDITIONS as readonly unknown[]).includes(v);
const isReason = (v: unknown): v is SignatureReason => (SIGNATURE_REASONS as readonly unknown[]).includes(v);

/** The reason behind a rule of step 4. */
export function askOf(ruleId: string): Ask {
  if (ruleId.startsWith('dup.')) return signature('earlier_copy');
  if (ruleId.startsWith(WORK)) return signature('always_ask');
  const name = ruleId.startsWith(PREFIX) ? ruleId.slice(PREFIX.length) : '';
  if (isCondition(name)) return term(name);
  if (isReason(name)) return signature(name);
  return OLDER_IDS.get(ruleId) ?? signature('unknown');
}

/** Every reason why this was asked, in the order in which the rules fired. */
export const asksOf = (rules: readonly { step: number; ruleId: string }[]): Ask[] =>
  rules.filter((r) => r.step === 4).map((r) => askOf(r.ruleId));

/** The names in what a registered rule answered, or null when any part of it is no reason we know. */
export function reasonsIn(answer: unknown): (Condition | SignatureReason)[] | null {
  if (!Array.isArray(answer)) return null;
  const names = answer.map((x: unknown) => {
    const ask = (typeof x === 'object' && x !== null ? x : {}) as Partial<Record<string, unknown>>;
    if (ask['list'] === 'term' && isCondition(ask['condition'])) return ask['condition'];
    return ask['list'] === 'signature' && isReason(ask['reason']) ? ask['reason'] : null;
  });
  return names.every((n) => n !== null) ? names : null;
}
