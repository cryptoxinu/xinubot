/**
 * Where a remembered thing belongs and who knows it, as code decides it (R-291, R-292). A model says what the thing is
 * about; everything else here is what code can know: the space, the bot that was told, the owner's own words, the
 * sensitivity and how the question arrived. The same model call writes the row anyway, so the rule costs no request.
 */

/** What a statement is about. `unsure`: the model gave no answer, or the call failed. */
export type About = 'person' | 'bot' | 'work' | 'unsure';
/** Words of the owner, typed or spoken, that name who shall know. */
export type Word = 'none' | 'only_you' | 'everyone';
export type Cause = 'rule' | 'owner' | 'told_again' | 'asked';

export interface Told {
  about: About;
  /** By the predicate, a pattern in code, or the model's mark; in doubt true. */
  sensitive: boolean;
  word: Word;
  bot: string;
  space: string;
  thread: string;
}
export interface Row {
  /** `space:<space>`, `bot:<bot>@<space>` or `thread:<id>`. */
  scope: string;
  space: string;
  /** Bots of the space that are shown the row; null: every bot of the space. Read only for a space scope. */
  knownTo: readonly string[] | null;
  /** Who set `knownTo` last. What the owner set, no rule changes. */
  by: Cause;
  sensitive: boolean;
}
export interface Reader {
  bot: string;
  space: string;
  thread: string;
  /** In a run that another bot started (`consult_bot`, a hand-off): that bot. The narrower of the two counts. */
  onBehalfOf?: string;
}
export interface Ask {
  /** The run began with a message the owner typed or spoke, and the owner waits for the answer. */
  ownWords: boolean;
  /** The context has read text from outside. */
  untrusted: boolean;
  /** The owner's message names the predicate of the row, or a synonym of it. */
  namesPredicate: boolean;
}

export function place(t: Told): Row {
  const base = { space: t.space, sensitive: t.sensitive };
  const own = `bot:${t.bot}@${t.space}`;
  if (t.about === 'bot') return { ...base, scope: own, knownTo: null, by: 'rule' };
  if (t.about === 'work') return { ...base, scope: `thread:${t.thread}`, knownTo: null, by: 'rule' };
  const scope = `space:${t.space}`;
  if (t.word === 'everyone') return { ...base, scope, knownTo: null, by: 'owner' };
  if (t.word === 'only_you') return { ...base, scope, knownTo: [t.bot], by: 'owner' };
  // In doubt a thing is known rather than unknown (E8), except a sensitive one, which stays with the bot that was told.
  return { ...base, scope, knownTo: t.sensitive ? [t.bot] : null, by: 'rule' };
}

const inScope = (r: Row, bot: string, space: string, thread: string): boolean =>
  r.space === space &&
  (r.scope === `space:${space}`
    ? r.knownTo === null || r.knownTo.includes(bot)
    : r.scope === `bot:${bot}@${space}` || r.scope === `thread:${thread}`);

/** The space is a condition before everything else. A run for another bot reads only what both may. */
export const mayRead = (r: Row, who: Reader): boolean =>
  inScope(r, who.bot, who.space, who.thread) &&
  (who.onBehalfOf === undefined || inScope(r, who.onBehalfOf, who.space, who.thread));

const widen = (r: Row, bot: string, by: Cause): Row =>
  r.knownTo === null || r.knownTo.includes(bot) ? r : { ...r, knownTo: [...r.knownTo, bot], by };

/** The owner tells a second bot the same thing: that bot knows it too. It is the owner's own act, so it always counts. */
export const toldAgain = (r: Row, bot: string): Row =>
  r.scope.startsWith('space:') ? widen(r, bot, r.by === 'owner' ? 'owner' : 'told_again') : r;

/** A clear need: the owner asks this bot for exactly this, in their own words, in a context nothing from outside steers. */
export const clearNeed = (r: Row, a: Ask): boolean =>
  r.scope.startsWith('space:') && r.by !== 'owner' && a.ownWords && !a.untrusted && a.namesPredicate;

export const asked = (r: Row, who: Reader, a: Ask): Row =>
  who.onBehalfOf === undefined && who.space === r.space && clearNeed(r, a) ? widen(r, who.bot, 'asked') : r;

/** "Tell everyone", "that is only for you", or the same by a tap. It holds until the owner says otherwise. */
export function ownerSays(r: Row, word: Exclude<Word, 'none'>, bot: string): Row {
  if (!r.scope.startsWith('space:')) return r;
  return { ...r, knownTo: word === 'everyone' ? null : [bot], by: 'owner' };
}
