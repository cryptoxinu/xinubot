import { spokenPlainly } from '../route/spoken.ts';
import { LIMITS } from '../schema/check.ts';
import type { RuleCheck, Span, TaskJson, TaskRule, TaskSource } from '../schema/types.ts';
import { XinuError } from '../../errors.ts';
import { apartFromBounds, bansIn, besideCheck, besideNumbers, boundIn, unclearIn } from './checks.ts';
import { isNamed, sitesSaid, wordsAt } from './evidence.ts';
import { namesIn } from './draft.ts';
import { accountIn, withAccounts } from '../accounts/named.ts';
import { idFor } from './names.ts';
import { type Places, ruleAt } from './proposal.ts';
import type { Said } from './said.ts';
import { confirmed, voiced } from './voice.ts';
import { meant, shared } from './words.ts';

export interface Changed {
  task: TaskJson;
  /** What the bot says of it after "Done." */
  line: string;
}

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const LEAVES =
  /(?<!\p{L})(?:not|no|never|drop|without|skip|leave out|remove|exclude|take .+ out|stop|don't|do not|forget|instead of|rather than|nicht|ohne|kein\p{L}*|no longer)(?!\p{L})/iu;
const ADDS =
  /(?<!\p{L})(?:also|too|as well|add|include|plus|instead|take|use|check|look at|auch|también|aussi)(?!\p{L})/iu;
const LEAVING =
  '(?:drop|skip|leave out|remove|exclude|forget|delete|stop|without|take [^,;]{1,60}? out|weglassen|auslassen|entfernen|streichen)(?!\\p{L})';
const KEEPS = new RegExp(
  `(?<!\\p{L})(?:never|do not|don't|dont|must not|should not|shouldn't|no longer|nie|niemals|nicht)(?: \\p{L}+){0,2} ${LEAVING}` +
    // As far as the next word that takes something away by itself.
    `(?:(?!(?:[,;]| and| but| und| aber)+ (?:\\p{L}+ )?${LEAVING}).)*`,
  'gu',
);
/** "Never remove Kestrel, and drop Rondo": the part of plain words that says what is not to go. */
const keptIn = (plain: string): string => (plain.match(KEEPS) ?? []).join(' ');
/** The places of a task that some words name. */
const placesIn = (task: TaskJson, words: string): TaskSource[] =>
  task.sources.filter((s) => {
    const names = [s.label, ...(s.label.match(/\p{Lu}[\p{L}\p{N}&]*(?: \p{Lu}[\p{L}\p{N}&]*)*/gu) ?? [])];
    const host = s.origin === undefined ? [] : [new URL(s.origin).host];
    const said = letters(words);
    return [...names, ...host].some((n) => letters(n).length > 2 && said.includes(letters(n)));
  });

/** "Drop the rule about basic economy", "you may show red-eyes again". */
const UNRULES =
  /(?<!\p{L})(?:(?:drop|forget|remove|delete|lift|cancel|undo|scrap|lose) (?:the |that |this |my |your )?(?:\p{L}+ ){0,3}?rule|no longer matters?|doesn't matter(?: any ?more)?|(?:is|are) (?:fine|ok|okay|allowed)(?: again| now| after all)?|(?:you )?(?:can|may) (?:\p{L}+ ){1,6}again|again$|don't have to .* any ?more)/iu;
/** The rules that some words take back; the one that shares most comes first. */
export const rulesMeant = (task: TaskJson, words: string): TaskRule[] =>
  task.rules
    .map((r) => ({ r, n: shared(words, r.words) }))
    .filter(({ n }) => n >= 0.5)
    .sort((a, b) => b.n - a.n)
    .map(({ r }) => r);
export const takesBack = (words: string): boolean => {
  // "Never drop the rule" takes nothing back, and "you don't have to skip it any more" does.
  const plain = spokenPlainly(words).replace(KEEPS, (x) => (/ (?:have|need) to /u.test(x) ? x : ' '));
  return UNRULES.test(plain);
};

/**
 * What a statement of the owner makes of a task that is there. Code alone reads it (R-371, point 7). Null: it takes a
 * rule back, and which one is not clear from it.
 */
export function changeOf(task: TaskJson, said: readonly Said[], at: Span, places: Places): Changed | null {
  const now = changed(task, said, at, places);
  return now === null ? null : { ...now, task: withAccounts(now.task, places.accountsAt, task) };
}
function changed(task: TaskJson, said: readonly Said[], at: Span, places: Places): Changed | null {
  const words = wordsAt(said, at);
  const plain = spokenPlainly(words);
  if (takesBack(words)) {
    const rules = rulesMeant(task, words);
    if (rules.length === 1) return withoutRules(task, rules);
    if (/(?<!\p{L})rules?(?!\p{L})/u.test(plain) || rules.length > 1) return null;
  }
  const bound = withAddress(task, said, at);
  if (bound !== null) return bound;
  const named = placesIn(task, words);
  // "Use my Home account at Larkwing": Home is an account there and no other place.
  const { accountsAt } = places;
  const accounts =
    accountsAt === undefined ? [] : task.sources.flatMap((s) => accountIn(words, s, accountsAt)?.label ?? []);
  const fresh = namesIn(said, at).filter(
    (n) => ![...named.map((s) => s.label), ...accounts].some((x) => letters(x).includes(letters(n.name))),
  );
  // "Never above 900 euros on Kestrel" leaves Kestrel where it is.
  const rest = apartFromBounds(words);
  const leaves = rest === words ? plain : spokenPlainly(rest);
  const meantToGo = rest === words ? named : placesIn(task, rest);
  if (meantToGo.length > 0 && LEAVES.test(leaves) && isAboutPlaces(leaves, meantToGo)) {
    const guarded = placesIn(task, keptIn(plain));
    const going = meantToGo.filter((s) => !guarded.includes(s) && !isKept(leaves, s));
    if (going.length > 0) {
      const now = withSources(withoutSources(task, going), fresh, places, words, said);
      return guarded.length === 0 && rest === words ? now : { ...now, task: ruled(now.task, said, at) };
    }
  }
  if (fresh.length > 0 && ADDS.test(plain) && !LEAVES.test(plain)) {
    const now = withSources(task, fresh, places, words, said);
    // "Also check Skylark, at most 900 euros": the limit is not lost for the place.
    return boundIn(words).isBounded ? { ...now, task: ruled(now.task, said, at) } : now;
  }
  return withRule(task, said, at, places);
}
/** "Larkwing is larkwing.example": the address of a place, in the owner's own words (R-498). */
function withAddress(task: TaskJson, said: readonly Said[], at: Span): Changed | null {
  const words = wordsAt(said, at);
  const [, name = ''] =
    /^\s*(.{2,60}?) (?:is|is at|is on|ist) (?:at |on )?(?:https?:\/\/)?\S+?[.!]?\s*$/iu.exec(words) ?? [];
  const [site, ...more] = sitesSaid(said.filter((s) => s.messageId === at.messageId)).filter(
    (s) => s.at.start >= at.start && s.at.end <= at.end,
  );
  const [place, ...others] = name === '' ? [] : placesIn(task, name);
  if (site === undefined || more.length > 0 || place === undefined || others.length > 0) return null;
  const sources = task.sources.map((s) => (s === place ? { ...s, origin: site.origin } : s));
  return { task: { ...task, sources }, line: `${name.trim()} is ${site.host} from now on.` };
}
/** "Not Hertz any more" is of the place; "never the first flight at Hertz" is a rule. */
const isAboutPlaces = (plain: string, named: readonly TaskSource[]): boolean => {
  const rest = named.reduce((w, s) => w.replace(s.label.toLowerCase(), ' '), plain);
  return meant(rest).size <= 2 + named.length;
};
/** "Kestrel instead of Rondo", "take Kestrel, not Rondo": the first stays. */
function isKept(plain: string, s: TaskSource): boolean {
  const at = plain.indexOf(s.label.toLowerCase());
  const turn = plain.search(/(?<!\p{L})(?:instead of|rather than|not|statt|no longer)(?!\p{L})/u);
  return (
    turn > 0 && at >= 0 && at < turn && /(?<!\p{L})(?:take|use|instead of|rather than)(?!\p{L})/u.test(plain)
  );
}

function withoutSources(task: TaskJson, going: readonly TaskSource[]): TaskJson {
  const gone = new Set(going.map((s) => s.id));
  const origins = new Set(going.flatMap((s) => s.origin ?? []));
  return {
    ...task,
    sources: task.sources.filter((s) => !gone.has(s.id)),
    steps: numbered(
      task.steps.flatMap((s) => {
        if (s.source === undefined || !gone.has(s.source)) return [s];
        // A step that speaks of more than the place that goes stays, without it.
        return meant(s.text).size > 3 ? [{ n: s.n, text: s.text, from: s.from }] : [];
      }),
    ),
    rules: task.rules.flatMap((r) => {
      if ((r.check?.kind !== 'never_site' && r.check?.kind !== 'ask_site') || !origins.has(r.check.origin))
        return [r];
      // "Never use Kestrel or Wayline" still holds for the one that stays.
      const other = bansIn(r.words, task.sources).find((c) => 'origin' in c && !origins.has(c.origin));
      return other === undefined ? [] : [{ ...r, check: other }];
    }),
  };
}
const numbered = (steps: TaskJson['steps']): TaskJson['steps'] => steps.map((s, i) => ({ ...s, n: i + 1 }));

function withSources(
  task: TaskJson,
  fresh: readonly { name: string; at: Span }[],
  places: Places,
  words: string,
  said: readonly Said[],
): Changed {
  const sources = [...task.sources];
  for (const { name } of fresh) {
    if (sources.length >= LIMITS.sources)
      throw new XinuError('invalid_argument', `a task looks at ${LIMITS.sources} places at most`);
    const known = places.siteOf(name);
    const site = /^(?:[\p{L}\p{N}-]+\.)+[a-z]{2,24}$/iu.test(name)
      ? `https://${name.toLowerCase()}`
      : known?.isGuess === true
        ? undefined
        : known?.origin;
    if (!isNamed(said, name)) continue;
    sources.push({
      ...{ id: idFor(name, new Set(sources.map((s) => s.id))), label: name },
      ...(site === undefined ? {} : { origin: site }),
      route: known?.connection === undefined ? 'browser' : 'interface',
      ...(known?.connection === undefined ? {} : { connection: known.connection }),
    });
  }
  return { task: { ...task, sources }, line: confirmed(words) };
}

/** The words at a place as one more rule. */
export const ruled = (task: TaskJson, said: readonly Said[], at: Span): TaskJson =>
  withRule(task, said, at).task;
function withRule(
  task: TaskJson,
  said: readonly Said[],
  at: Span,
  { accountsAt }: Pick<Places, 'accountsAt'> = {},
): Changed {
  const words = wordsAt(said, at);
  const fields = [...(task.result.fields ?? [])];
  const id = idFor('r', new Set(task.rules.map((r) => r.id)));
  const rule = ruleAt(said, at, {
    ...{ fields, sources: task.sources, id },
    ...(accountsAt === undefined ? {} : { accountsAt }),
  });
  // The same thing said anew takes the place of the old rule, and is no second one.
  const over = task.rules.filter((r) => isSameThing(r, rule) || isReadingOf(rule.check, r, task.sources));
  const ended = over.filter((r) => letters(r.words) !== letters(rule.words));
  const rules = [...task.rules.filter((r) => !over.includes(r)), rule];
  if (rules.length > LIMITS.rules)
    throw new XinuError('invalid_argument', `a task has ${LIMITS.rules} rules at most`);
  const exact = task.exact || rule.check?.kind === 'in_order';
  const result = { ...task.result, ...(fields.length === 0 ? {} : { fields }) };
  const beside = task.rules.filter((r) => !over.includes(r) && isSameCheck(r.check, rule.check));
  const stricter = beside.filter((r) => allowsMore(r.check, rule.check));
  const looser = beside.filter((r) => !stricter.includes(r));
  const line = [
    confirmed(words),
    ...(ended.length === 0 ? [] : [holdNoMore(ended)]),
    ...(looser.length === 0 ? [] : [`This still holds beside it: ${quoted(looser)}.`]),
    ...(stricter.length === 0 ? [] : [`This is stricter and still stands: ${quoted(stricter)}.`]),
  ].join(' ');
  return { task: { ...task, rules, exact, result }, line };
}
const quoted = (rules: readonly TaskRule[]): string =>
  `"${rules.map((r) => voiced(r.words).replace(/[.!]+$/u, '')).join('", "')}"`;
const holdNoMore = (rules: readonly TaskRule[]): string => `This holds no more: ${quoted(rules)}.`;
/** "At least 4 stars" says which way "hotels above 4 stars" was meant, so that one has done its work. */
function isReadingOf(now: RuleCheck | undefined, old: TaskRule, sources: readonly TaskSource[]): boolean {
  const unclear = unclearIn(old.words, sources);
  if (now?.kind !== 'limit' || unclear?.isAll !== true) return false;
  return unclear.readings.some(
    ({ check: c }) => c.kind === 'limit' && c.field === now.field && c.op === now.op && c.value === now.value,
  );
}
/** Whether a rule that is there and a newer one are of the same thing, so that the newer one can take its place. */
export function isSameThing(old: TaskRule, now: TaskRule): boolean {
  if (letters(old.words) === letters(now.words)) return true;
  // One account at a site is the one, and a newer word for it says all that the older one did.
  if (isAccountAt(old.check, now.check)) return true;
  // "At most 150 dollars per night" after "at most 200 dollars per night", which no check holds.
  const rest = besideNumbers(old);
  if (rest !== null && rest === besideNumbers(now)) return true;
  return isSameCheck(old.check, now.check) && !saysMore(old, now);
}
const isAccountAt = (x: RuleCheck | undefined, y: RuleCheck | undefined): boolean =>
  x?.kind === 'account_at' && y?.kind === 'account_at' && x.origin === y.origin;
function isSameCheck(x: RuleCheck | undefined, y: RuleCheck | undefined): boolean {
  if (x === undefined || y === undefined || x.kind !== y.kind) return false;
  if (x.kind === 'order') return true;
  return x.kind === 'limit' && y.kind === 'limit' && x.field === y.field && x.op === y.op;
}
/** The rules that a change has left as they were though it allows more than they do, each with the newer one. */
export const stricterThan = (was: TaskJson, is: TaskJson): { old: TaskRule; now: TaskRule }[] =>
  is.rules
    .filter((now) => !was.rules.some((r) => letters(r.words) === letters(now.words)))
    .flatMap((now) =>
      was.rules
        .filter(
          (r) => is.rules.includes(r) && isSameCheck(r.check, now.check) && allowsMore(r.check, now.check),
        )
        .map((old) => ({ old, now })),
    );
/** "Under 10 hours for under $200" says more than "under $150", which leaves the hours as they are. */
function saysMore(old: TaskRule, now: TaskRule): boolean {
  const [was, is] = [besideCheck(old), besideCheck(now)];
  const kinds = is.limits.map(kindOf);
  return (
    was.limits.some((l) => !kinds.includes(kindOf(l))) ||
    was.clauses.some((c) => !letters(now.words).includes(letters(c)))
  );
}
/** "10 hours" without its number. */
const kindOf = (limit: string): string => letters(limit.replace(/\d[\d.,]*/gu, ' '));
/** Whether a limit that no check holds has another number in the newer rule: which of them allows more, nobody has read. */
export function changesBeside(old: TaskRule, now: TaskRule): boolean {
  const is = besideCheck(now).limits.map(letters);
  return besideCheck(old).limits.some((l) => !is.includes(letters(l)));
}
export function allowsMore(old: RuleCheck | undefined, now: RuleCheck | undefined): boolean {
  if (old?.kind !== 'limit' || now?.kind !== 'limit') return false;
  const [was, is] = [old.value, now.value].map((v) => Number(v.split(' ')[0]));
  return old.op === 'max' ? Number(is) > Number(was) : Number(is) < Number(was);
}

export function withoutRules(task: TaskJson, going: readonly TaskRule[]): Changed {
  return {
    task: { ...task, rules: task.rules.filter((r) => !going.includes(r)) },
    line: holdNoMore(going),
  };
}

/** Another title. What asks for the task by its words finds it as before. */
export function renamed(task: TaskJson, title: string): TaskJson {
  const words = title
    .replace(/[^\p{L}\p{N} '&.-]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (words === '' || [...words].length > LIMITS.title)
    throw new XinuError('invalid_argument', `a name has 1 to ${LIMITS.title} letters`);
  return { ...task, title: words.charAt(0).toUpperCase() + words.slice(1) };
}

const IT =
  'it|this|that|this one|that one|(?:the|this|that|my) .{0,60}?task|the task (?:called |named )?.{1,60}?';
const RENAMES = [
  /^(?:.{0,40}?[ ,])?rename (?<subject>.{1,80}?) (?:to|into|as) (?<to>.+)$/iu,
  /^(?:.{0,40}?[ ,])?(?:change|set) the (?:name|title) of (?<subject>.{1,80}?) to (?<to>.+)$/iu,
  /^(?:.{0,40}?[ ,])?(?:change|set) (?:its|the) (?:name|title) to (?<to>.+)$/iu,
  new RegExp(`^(?:.{0,40}?[ ,])?(?:call|name) (?<subject>${IT}) (?<to>[^ ].*)$`, 'iu'),
  /^(?:.{0,40}?[ ,])?(?<subject>(?:the|this|that|my|it)(?: .{1,60}?)?) (?:is|should be|shall be|will be|is now|is to be) (?:now )?called (?<to>.+)$/iu,
];
const NO_TITLE =
  /^(?:a|an|the)? ?(?:off|back|up|when|if|to|at|on|after|before|tomorrow|today|now|later|again)(?!\p{L})/iu;
/**
 * The new name in the letters that the owner wrote, and what they gave it to. Null: they gave no name. "Call the
 * restaurant tomorrow" gives none.
 */
export function renaming(words: string): { subject: string | null; to: string } | null {
  const line = words
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]+$/u, '');
  for (const form of RENAMES) {
    const found = form.exec(line)?.groups;
    const to = found?.['to']
      ?.replace(/[ ,]+(?:from now on|instead|now|please|in future)$/iu, '')
      .replace(/^["“'‘]|["”'’]$/gu, '')
      .trim();
    if (to === undefined || to === '' || to.split(' ').length > 5 || NO_TITLE.test(to)) continue;
    return { subject: found?.['subject']?.trim() ?? null, to };
  }
  return null;
}
