import { spokenPlainly } from '../route/spoken.ts';
import { LIMITS } from '../schema/check.ts';
import type { RuleCheck, Span, TaskJson, TaskRule, TaskSource } from '../schema/types.ts';
import { XinuError } from '../../errors.ts';
import { isNamed, wordsAt } from './evidence.ts';
import { namesIn } from './draft.ts';
import { idFor } from './names.ts';
import { type Places, ruleAt } from './proposal.ts';
import type { Said } from './said.ts';
import { confirmed, voiced } from './voice.ts';

export interface Changed {
  task: TaskJson;
  /** What the bot says of it after "Done." */
  line: string;
  /** One of the owner's rules goes or allows more: not without their tap once outside text was read (R-373, point 3). */
  loosens: TaskRule[];
}

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const LEAVES =
  /(?<!\p{L})(?:not|no|never|drop|without|skip|leave out|remove|exclude|take .+ out|stop|don't|do not|forget|instead of|rather than|nicht|ohne|kein\p{L}*|no longer)(?!\p{L})/iu;
const ADDS =
  /(?<!\p{L})(?:also|too|as well|add|include|plus|instead|take|use|check|look at|auch|también|aussi)(?!\p{L})/iu;
const LITTLE = new Set(
  `the a an and or of in on at to for with without me my i you your it its that this these those them they is are be do does
  don not no never always any anything from now future please also too more longer rule rules drop forget remove show give
  tell again can may should again ok okay about one ones skip leave out include check use take will would want need`.split(
    /\s+/,
  ),
);
const meant = (s: string): Set<string> =>
  new Set(
    (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((w) => !LITTLE.has(w) && w.length > 1)
      .map((w) => (w.length > 4 ? w.replace(/(?:ings?|ies|es|s|en|e)$/u, '') : w)),
  );
/** How much of the shorter of two texts stands in the other, from 0 to 1 (rule 12 of the lane). */
export function shared(a: string, b: string): number {
  const [x, y] = [meant(a), meant(b)];
  const least = Math.min(x.size, y.size);
  return least === 0 ? 0 : [...x].filter((w) => y.has(w)).length / least;
}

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
export const takesBack = (words: string): boolean => UNRULES.test(spokenPlainly(words));

/**
 * What a statement of the owner makes of a task that is there. Code alone reads it (R-371, point 7). Null: it takes a
 * rule back, and which one is not clear from it.
 */
export function changeOf(task: TaskJson, said: readonly Said[], at: Span, places: Places): Changed | null {
  const words = wordsAt(said, at);
  const plain = spokenPlainly(words);
  if (takesBack(words)) {
    const rules = rulesMeant(task, words);
    if (rules.length === 1) return withoutRules(task, rules);
    if (/(?<!\p{L})rules?(?!\p{L})/u.test(plain) || rules.length > 1) return null;
  }
  const named = placesIn(task, words);
  const fresh = namesIn(said, at).filter(
    (n) => !named.some((s) => letters(s.label).includes(letters(n.name))),
  );
  if (named.length > 0 && LEAVES.test(plain) && isAboutPlaces(plain, named)) {
    const going = named.filter((s) => !isKept(plain, s));
    if (going.length > 0) return withSources(withoutSources(task, going), fresh, places, words, said);
  }
  if (fresh.length > 0 && ADDS.test(plain) && !LEAVES.test(plain))
    return withSources(task, fresh, places, words, said);
  return withRule(task, said, at);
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
    rules: task.rules.filter((r) => r.check?.kind !== 'never_site' || !origins.has(r.check.origin)),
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
      : known?.origin;
    if (!isNamed(said, name)) continue;
    sources.push({
      ...{ id: idFor(name, new Set(sources.map((s) => s.id))), label: name },
      ...(site === undefined ? {} : { origin: site }),
      route: known?.connection === undefined ? 'browser' : 'interface',
      ...(known?.connection === undefined ? {} : { connection: known.connection }),
    });
  }
  return { task: { ...task, sources }, line: confirmed(words), loosens: [] };
}

function withRule(task: TaskJson, said: readonly Said[], at: Span): Changed {
  const words = wordsAt(said, at);
  const fields = [...(task.result.fields ?? [])];
  const id = idFor('r', new Set(task.rules.map((r) => r.id)));
  const rule = ruleAt(said, at, { fields, sources: task.sources, id });
  // The same thing said anew takes the place of the old rule, and is no second one.
  const over = task.rules.filter((r) => isSameThing(r, rule));
  const loosens = over.filter((r) => allowsMore(r.check, rule.check));
  const rules = [...task.rules.filter((r) => !over.includes(r)), rule];
  if (rules.length > LIMITS.rules)
    throw new XinuError('invalid_argument', `a task has ${LIMITS.rules} rules at most`);
  const exact = task.exact || rule.check?.kind === 'in_order';
  const result = { ...task.result, ...(fields.length === 0 ? {} : { fields }) };
  return { task: { ...task, rules, exact, result }, line: confirmed(words), loosens };
}
function isSameThing(a: TaskRule, b: TaskRule): boolean {
  if (letters(a.words) === letters(b.words)) return true;
  const [x, y] = [a.check, b.check];
  if (x === undefined || y === undefined || x.kind !== y.kind) return false;
  if (x.kind === 'order') return true;
  return x.kind === 'limit' && y.kind === 'limit' && x.field === y.field && x.op === y.op;
}
function allowsMore(old: RuleCheck | undefined, now: RuleCheck | undefined): boolean {
  if (old?.kind !== 'limit' || now?.kind !== 'limit') return false;
  const [was, is] = [old.value, now.value].map((v) => Number(v.split(' ')[0]));
  return old.op === 'max' ? Number(is) > Number(was) : Number(is) < Number(was);
}

export function withoutRules(task: TaskJson, going: readonly TaskRule[]): Changed {
  return {
    task: { ...task, rules: task.rules.filter((r) => !going.includes(r)) },
    line: `This holds no more: "${going.map((r) => voiced(r.words).replace(/[.!]+$/u, '')).join('", "')}".`,
    loosens: [...going],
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
