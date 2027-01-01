import { XinuError } from '../../errors.ts';
import { type AccountsAt, accountRule, withAccounts } from '../accounts/named.ts';
import { idFor } from './names.ts';
import { LIMITS, ruleCheck, withActs } from '../schema/check.ts';
import {
  INPUT_TYPES,
  type InputType,
  type RuleCheck,
  type Span,
  type TaskInput,
  type TaskJson,
  type TaskRule,
  type TaskSource,
  type TaskStep,
} from '../schema/types.ts';
import { STAND_IN } from '../route/spoken.ts';
import { bannedActs, isOnlySites, siteBansIn } from './bans.ts';
import { boundIn, checkFor, isPartlyOnly, isPartlyWithout, mayBeLimit } from './checks.ts';
import {
  besideIt,
  clauses,
  isNamed,
  isRule,
  leftOut,
  openerOf,
  placeOf,
  refusalAt,
  sitesSaid,
  wordsAt,
} from './evidence.ts';
import { giveItem, isOfAnother } from './items.ts';
import type { KeptItem, Said } from './said.ts';
import { withoutStandIns } from './voice.ts';
import { COMMA, isAsking, meant } from './words.ts';

/** What the writer answers, or code by itself. Nothing in it counts before it was held against the owner's words. */
export interface Proposal {
  title: string;
  /** The owner's words for when it is meant. */
  when: string;
  inputs: { name: string; type: string; required: boolean; choices?: string[]; assume?: string }[];
  /** `label`: their words for the place. `name`: the place alone. `site`: its address, when they said it. */
  sources: { label: string; name?: string; site?: string }[];
  steps: { words: string; source?: string }[];
  rules: { words: string; check?: unknown }[];
  exact: boolean;
  result: { form: string; fields: string[] };
}
/** What code knows of places by itself. */
export interface Places {
  /**
   * The address of a site that the owner named, from the list of sites, a connection or an item of the vault.
   * `isGuess`: only a search has found it, so it is asked and not bound.
   */
  siteOf(name: string): { origin: string; connection?: string; isGuess?: true } | null;
  /** The owner's accounts at a site, by name. Missing: nobody here knows them. */
  accountsAt?: AccountsAt;
}
export interface Made {
  task: TaskJson;
  /** What the owner's words do not hold, as they read it under the answer. */
  notSure: Doubted[];
  /** Parts of the owner's words of which the proposal had nothing, or not all. They are kept as they were said. */
  missed: string[];
}
/**
 * `say`: what the button puts into the composer after "Change [title]: ". `isVault`: it opens the vault instead.
 * `isLine`: `what` is the whole line, and not only what is not sure.
 */
export interface Doubted {
  what: string;
  isLine?: true;
  say?: string;
  isVault?: true;
}

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const short = (s: string, max: number): string => {
  const all = [...clean(s)];
  return all.length <= max ? all.join('') : `${all.slice(0, max - 1).join('')}…`;
};
const standIn = (i: KeptItem): string => `[vault: ${i.title}]`;
const FORMS = ['comparison', 'table', 'text', 'file'] as const;

/** Whether a title says nothing that the owner did not: no name, no number and no address of its own. */
function titleOf(said: readonly Said[], title: string, when: string): string {
  const words = clean(title).replace(/[^\p{L}\p{N} '&.-]+/gu, '');
  const own = (w: string): boolean => isNamed(said, w);
  const plain = words
    .split(' ')
    .filter(
      (w, i) => own(w) || (!/[\d.]/.test(w) && (i === 0 || !/^\p{Lu}/u.test(w)) && /^[\p{L}'-]+$/u.test(w)),
    );
  const fit = plain.join(' ');
  if (
    fit === '' ||
    [...fit].length > LIMITS.title ||
    plain.length > 5 ||
    !startsPlainly(said, plain[0] ?? '')
  )
    return short(titleFrom(when), LIMITS.title);
  return fit.charAt(0).toUpperCase() + fit.slice(1);
}
/** A capital at the start of a title hides whether the word is a name, so it has to be a word that people use. */
const COMMON = new Set(
  `trip travel search flight flights hotel hotels car cars rental price prices compare comparison daily weekly monthly
  morning evening report review summary check planning plan meeting meetings mail inbox invoice invoices expense expenses
  recipe recipes restaurant restaurants gift gifts news weather workout book books film films shopping grocery groceries
  apartment flat house job jobs contract contracts paper papers doctor appointment appointments train trains taxi wine
  event events product products market company legal translation photo photos music podcast podcasts insurance quote quotes
  offer offers list notes reading research route routes schedule task work writing letter letters bank statement tax client
  customer supplier delivery parcel packing weekend date dinner lunch`.split(/\s+/),
);
const startsPlainly = (said: readonly Said[], w: string): boolean =>
  isNamed(said, w) || COMMON.has(w.toLowerCase());
const TITLE_ENDS = new RegExp(String.raw`(?:${COMMA}|[:;!?]).*$|\.(?:\s.*)?$`, 'u');
export function titleFrom(said: string): string {
  const spoken = said.replace(STAND_IN, ' ').replace(/[’‘]/gu, "'");
  // "hey I want you to whenever I ask you to log into point.me": it begins where the moment does.
  const moment = spoken.search(
    /(?<!\p{L})(?:when(?:ever)?|every ?time|each time|any ?time|if|once) (?:i|we)(?!\p{L})/iu,
  );
  const when = spoken.slice(moment > 0 ? moment : openerOf(spoken));
  const about =
    /["“']([^"”']{2,40})["”']/u.exec(when)?.[1] ??
    /\b(?:for|about|to|want|need|say|send you|give you|is) (?:(?:you|a|an|the|my|some|any|to|me|new) )*(.+)$/iu.exec(
      when,
    )?.[1] ??
    when;
  const words = clean(about)
    .replace(TITLE_ENDS, '')
    .replace(
      / (?:and |then )+(?:check|look|compare|give|find|show|tell|open|search|sort|list|sum|add|send|use)(?!\p{L}).*$/iu,
      '',
    )
    .replace(
      /^(?:log ?in(?:to)?(?: at| to)?|check|look (?:up|at|for|into)|find|book|compare|prepare|clean up|open|do|make|write|get|plan|search(?: for)?) (?:my |the |a |an )?(?=.)/iu,
      '',
    )
    .split(' ')
    .slice(0, 4)
    .join(' ');
  return words === '' ? 'New task' : words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * "I would like it if you kept to this: for a meal plan, check Ladle." The writer tells the moment in words of its own,
 * and the owner says it right after the words that lead up to it. Both are kept together, so that nothing is lost.
 */
function momentAfterLead(said: readonly Said[], when: string): Span | null {
  const [first] = said;
  if (first === undefined) return null;
  const { messageId, words } = first;
  const [lead, next] = clauses(words, { messageId, start: 0, end: words.length });
  if (lead === undefined || next === undefined) return null;
  const at = { ...lead, end: next.end };
  if (isRule(wordsAt(said, at))) return null;
  return isToldBy(when, wordsAt(said, next)) ? at : null;
}
/** Whether what the writer says of the moment holds all that these words are about. */
function isToldBy(when: string, words: string): boolean {
  const told = meant(when);
  const about = [...meant(words)].filter((w) => !isAsking(w));
  return about.length > 0 && about.every((w) => told.has(w));
}

/** Keep both kinds of instructions whole, including refusals and what the writer missed. */
export function requireFits(task: TaskJson): void {
  for (const part of ['steps', 'rules'] as const)
    if (task[part].length > LIMITS[part])
      throw new XinuError('invalid_argument', 'too many instructions for one task', { taskLimit: part });
}

/** Makes a task of a proposal: only what the owner's words hold, with where each part stands in them (R-371, point 4). */
export function madeOf(p: Proposal, said: readonly Said[], o: Parameters<typeof assembled>[2]): Made {
  const made = assembled(p, said, o);
  requireFits(made.task);
  return made;
}

/** The first reading may be over the limit. The writer still gets its one chance to include missing words. */
function assembled(
  p: Proposal,
  said: readonly Said[],
  o: {
    id: string;
    places: Places;
    at: number;
    taken: ReadonlySet<string>;
    madeBy: TaskJson['madeBy'];
    name?: string;
    /** Where the statement stands. What nothing was made of there is kept as it was said. */
    whole?: readonly Span[];
  },
): Made {
  const notSure: Doubted[] = [];
  const doubt = (what: string, more: Omit<Doubted, 'what'> = {}): void => {
    if (!notSure.some((x) => x.what === what)) notSure.push({ what: withoutStandIns(what), ...more });
  };
  /** The places that something was made of. */
  const used: Span[] = [];
  const quoted = (words: string, what: string): Span | null => {
    const at = placeOf(said, words);
    if (at !== null) used.push(at);
    if (at === null && clean(words) !== '') doubt(`${what} "${short(words, 60)}"`);
    return at;
  };
  const whenAt = placeOf(said, p.when) ?? momentAfterLead(said, p.when);
  const when = short(whenAt === null ? firstWords(said) : wordsAt(said, whenAt), LIMITS.text);
  const title = titleOf(said, p.title, when);
  // Where the writer quoted nothing, the first words stand in for the moment. A rule among them is still a rule.
  const isOwnRule = whenAt === null && isRule(when) && !isToldBy(p.when, when);
  used.push(...(isOwnRule ? [] : [whenAt ?? placeOf(said, when) ?? []].flat()));

  const sites = sitesSaid(said);
  const fields = [...new Set(p.result.fields.map(clean))]
    .filter((f) => f !== '' && isNamed(said, f))
    .slice(0, 30);
  const sources: TaskSource[] = [];
  const idOf = new Map<string, string>();
  const placed: Span[] = [];
  for (const s of p.sources.slice(0, LIMITS.sources)) {
    const at = quoted(s.label, 'the place');
    if (at === null) continue;
    placed.push(at);
    const label = short(wordsAt(said, at), LIMITS.text);
    const name = s.name !== undefined && placeOf(said, s.name) !== null ? clean(s.name) : label;
    const spoken =
      sites.find((x) => x.at.messageId === at.messageId && x.at.start >= at.start && x.at.end <= at.end) ??
      sites.find((x) => [s.site, s.name].some((w) => w !== undefined && hostOf(w) === x.host));
    const nameAt = placeOf(said, name);
    used.push(...(spoken === undefined ? [] : [spoken.at]), ...(nameAt === null ? [] : [nameAt]));
    const known = o.places.siteOf(name);
    const place = short(name, 40);
    if (spoken === undefined && known?.isGuess === true) {
      // Nobody but a search says so: the owner says it, and then it is an address that they said (R-498).
      const host = new URL(known.origin).host;
      doubt(`is ${place} ${host}?`, { say: `${place} is ${host}.` });
    } else if (s.site !== undefined && spoken === undefined && known === null && !isNamed(said, s.site))
      doubt(`the address of ${place}`, { say: `${place} is ` });
    const origin = spoken?.origin ?? (known?.isGuess === true ? undefined : known?.origin);
    const id = idFor(name, new Set(sources.map((x) => x.id)));
    if (sources.some((x) => x.label === label)) continue;
    idOf.set(clean(s.label).toLowerCase(), id).set(name.toLowerCase(), id);
    const page =
      spoken === undefined || known?.connection !== undefined || fields.length !== 1 || fields[0] !== 'price'
        ? null
        : pricePage(said, spoken.at, spoken.origin, o.whole);
    sources.push({
      ...{ id, label },
      ...(origin === undefined ? {} : { origin }),
      route: page !== null ? 'fetch' : known?.connection === undefined ? 'browser' : 'interface',
      ...(page === null ? {} : { page }),
      ...(known?.connection === undefined ? {} : { connection: known.connection }),
    });
  }
  const steps: TaskStep[] = [];
  /** What was proposed as a step, and what the owner has refused in the same breath. */
  const refused: Span[] = [];
  for (const s of p.steps) {
    const at = quoted(s.words, 'the step');
    if (at === null) continue;
    const refusal = refusalAt(said, at);
    if (refusal !== null) {
      refused.push(refusal);
      continue;
    }
    const source = s.source === undefined ? undefined : idOf.get(clean(s.source).toLowerCase());
    steps.push({
      ...{ n: steps.length + 1, text: short(wordsAt(said, at), LIMITS.text) },
      ...(source === undefined ? {} : { source }),
      from: [at],
    });
  }
  const rules: TaskRule[] = [];
  const { accountsAt } = o.places;
  const about = { fields, sources, ...(accountsAt === undefined ? {} : { accountsAt }) };
  for (const r of p.rules) {
    const quote = quoted(r.words, 'the rule');
    const at = quote === null ? null : (refusalAt(said, quote) ?? quote);
    if (at === null || rules.some((x) => x.from.start === at.start && x.from.messageId === at.messageId))
      continue;
    rules.push(ruleAt(said, at, { ...about, proposed: r.check, id: `r${rules.length + 1}` }));
  }
  for (const at of refused)
    if (!rules.some((x) => overlap(x.from, at)))
      rules.push(ruleAt(said, at, { ...about, id: `r${rules.length + 1}` }));
  used.push(...rules.map((r) => r.from));
  const named = [...p.inputs.flatMap((i) => [i.assume ?? '', ...(i.choices ?? [])]), ...p.result.fields];
  used.push(...named.flatMap((w) => placeOf(said, w) ?? []));
  for (const { messageId, items, masked } of said)
    used.push(...[...items, ...masked].map(({ start, end }) => ({ messageId, start, end })));
  const whole = o.whole === undefined ? [] : [...o.whole, ...besideIt(said, o.whole, placed)];
  const missed = leftOut(said, whole, used);
  for (const at of missed) {
    if (isRule(wordsAt(said, at))) rules.push(ruleAt(said, at, { ...about, id: `r${rules.length + 1}` }));
    else {
      const step = { n: 0, text: short(wordsAt(said, at), LIMITS.text), from: [at] };
      const next = steps.findIndex((s) => (s.from[0]?.start ?? 0) > at.start);
      steps.splice(next < 0 ? steps.length : next, 0, step);
    }
  }
  steps.forEach((s, i) => (s.n = i + 1));
  const inputs: TaskInput[] = p.inputs.slice(0, LIMITS.inputs).flatMap((i): TaskInput[] => {
    const name = short(i.name.replace(/[^\p{L}\p{N} _-]+/gu, ''), 40);
    if (name === '' || !INPUT_TYPES.includes(i.type as InputType)) return [];
    const choices = (i.choices ?? []).filter((c) => placeOf(said, c) !== null).slice(0, 20);
    const at = i.assume === undefined ? null : placeOf(said, i.assume);
    return [
      {
        ...{ name, type: i.type as InputType, required: i.required },
        ...(i.type === 'choice' ? { choices } : {}),
        ...(at === null
          ? {}
          : {
              assume: {
                from: 'default',
                value: short(wordsAt(said, at), 200),
                words: short(wordsAt(said, at), 200),
              },
            }),
      },
    ];
  });
  for (const { items, messageId, masked } of said) {
    for (const item of items) {
      // The login of another sentence can be of another thing, and then it is none of this task's.
      const isTold = o.whole?.some((w) => overlap(w, { ...item, messageId })) ?? true;
      const isOther = !isTold && isOfAnother(said, messageId, item, sources);
      if (!giveItem(said, messageId, item, sources, isOther) && !isOther)
        doubt(`where ${withoutStandIns(standIn(item))} is used`);
      // The value is never shown: where it ends is to be seen in the vault alone.
      if (item.isDoubtful === true)
        doubt(`whether ${withoutStandIns(`password ${standIn(item)}`)} ends where I took it to`, {
          isVault: true,
        });
    }
    if (masked.length > 0) doubt('a code or a password in your words, which I did not keep');
  }
  const form = FORMS.find((f) => f === p.result.form) ?? (sources.length > 1 ? 'comparison' : 'text');
  const task: TaskJson = {
    ...{ v: 1, id: o.id, name: o.name ?? idFor(title, o.taken), title, when, notFor: [] },
    ...{ inputs: inputs.filter((i, n) => inputs.findIndex((x) => x.name === i.name) === n), sources, steps },
    ...{ exact: p.exact && EXACT.test(said.map((s) => s.words).join(' ')), rules },
    result: { form, ...(fields.length === 0 ? {} : { fields }) },
    ...{ madeBy: o.madeBy, taughtAt: new Date(o.at).toISOString() },
  };
  return { task: withAccounts(task, accountsAt), notSure, missed: missed.map((at) => wordsAt(said, at)) };
}
/** Keep the exact path in the teaching sentence. A host suggested by the writer is not a page. */
function pricePage(said: readonly Said[], at: Span, origin: string, whole?: readonly Span[]): string | null {
  const text = said.find((s) => s.messageId === at.messageId)?.words ?? '';
  const start = at.start - 'https://'.length;
  if (start < 0 || text.slice(start, at.start).toLowerCase() !== 'https://') return null;
  const raw =
    text
      .slice(start)
      .split(/[\s<>"']/u, 1)[0]
      ?.replace(/[.,;!?)]+$/u, '') ?? '';
  if (
    whole !== undefined &&
    !whole.some((w) => w.messageId === at.messageId && w.start <= start && start + raw.length <= w.end)
  )
    return null;
  const url = URL.parse(raw);
  return url !== null &&
    url.origin === origin &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.href.length <= LIMITS.text
    ? url.href
    : null;
}

/** What of the words of a statement a proposal does not hold. */
export const missedBy = (p: Proposal, said: readonly Said[]): string[] =>
  assembled(p, said, {
    ...{ id: '', places: { siteOf: () => null }, at: 0, taken: new Set<string>(), madeBy: 'owner' },
    whole: said.map((s) => ({ messageId: s.messageId, start: 0, end: s.words.length })),
  }).missed;
const overlap = (a: Span, b: Span): boolean =>
  a.messageId === b.messageId && a.start < b.end && b.start < a.end;
const hostOf = (s: string): string =>
  s
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
const EXACT =
  /(?<!\p{L})(?:exactly|in (?:this|that) (?:exact )?order|step by step|strictly|genau|in dieser reihenfolge|precisely)(?!\p{L})/iu;
const firstWords = (said: readonly Said[]): string =>
  clean(said[0]?.words ?? '')
    .split(/(?<=[,.:;!?])\s/u)[0]
    ?.replace(/[,.:;!?]+$/u, '') || 'Asked for by its name';

/** A rule with the words at a place, byte for byte, and a check where one can be made (R-371, rule 8 of the lane). */
export function ruleAt(
  said: readonly Said[],
  at: Span,
  o: {
    fields: string[];
    sources: readonly TaskSource[];
    proposed?: unknown;
    id: string;
    accountsAt?: AccountsAt;
  },
): TaskRule {
  const words = wordsAt(said, at);
  const check =
    checkFor(words, o.sources) ??
    provenCheck(o.proposed, words, o.fields, o.sources) ??
    (o.accountsAt === undefined ? undefined : accountRule(words, o.sources, o.accountsAt));
  if (check !== undefined) for (const f of fieldsOf(check)) if (!o.fields.includes(f)) o.fields.push(f);
  return { id: o.id, words, from: at, ...(check === undefined ? {} : { check }) };
}
const fieldsOf = (c: RuleCheck): string[] =>
  c.kind === 'must_show' || c.kind === 'limit'
    ? [c.field]
    : c.kind === 'order'
      ? c.by.map((b) => b.field)
      : [];

/** A check that the model proposed counts only when each value in it stands in the rule's own words. */
function provenCheck(
  v: unknown,
  words: string,
  fields: readonly string[],
  sources: readonly TaskSource[],
): RuleCheck | undefined {
  try {
    ruleCheck(v, 'check');
  } catch {
    return undefined;
  }
  const c = withActs(v as RuleCheck);
  // Which way a bound goes, and what it leaves allowed, is read by code: where code is not sure, the words hold.
  const { isBounded, isRefused } = boundIn(words);
  const isOfBound =
    c.kind === 'limit' || c.kind === 'never_act' || (c.kind === 'leave_out' && /^[gl]t$/.test(c.op));
  if (c.kind === 'limit' && !mayBeLimit(words, sources)) return undefined;
  // What holds at some time or place alone is no check for always, whoever proposes it.
  const asks = c.kind === 'ask_before' || c.kind === 'ask_site';
  if (!asks && isPartlyOnly(words, sources)) return undefined;
  if ((isOfBound && isBounded) || (c.kind === 'never_site' && isRefused)) return undefined;
  const low = words.toLowerCase();
  const known = (field: string): boolean => fields.includes(field) || low.includes(field.toLowerCase());
  const at = (origin: string): boolean =>
    sources.some(
      (s) =>
        s.origin === origin && (low.includes(s.label.toLowerCase()) || low.includes(new URL(origin).host)),
    );
  switch (c.kind) {
    case 'sources_all':
    case 'codes_all':
    case 'in_order':
      return c;
    case 'never_act':
    case 'ask_before': {
      const act = c.act.filter((a) => low.includes(a));
      if (act.length === 0) return undefined;
      const { never } = bannedActs(words);
      return {
        kind: c.kind === 'never_act' && act.every((a) => never.includes(a)) ? c.kind : 'ask_before',
        act,
      };
    }
    case 'only_sites':
      return c.origins.every(at) && isOnlySites(words, sources) ? c : undefined;
    case 'never_site': {
      if (!at(c.origin)) return undefined;
      const site = sources.find((s) => s.origin === c.origin);
      return site !== undefined && siteBansIn(words, [site])[0]?.isWhole === true
        ? c
        : { kind: 'ask_site', origin: c.origin };
    }
    case 'ask_site':
      return at(c.origin) ? c : undefined;
    // No model knows the id of an account. Code finds it by the name that the owner says (`accountRule`).
    case 'account_at':
      return undefined;
    case 'leave_out':
      return known(c.field) && low.includes(c.value.toLowerCase()) && !isPartlyWithout(words, c.value)
        ? c
        : undefined;
    case 'limit':
      return known(c.field) && low.replace(/[.,'\s]/g, '').includes(c.value.split(' ')[0] ?? '?')
        ? c
        : undefined;
    case 'order':
      return c.by.every((b) => known(b.field)) ? c : undefined;
    case 'must_show':
      return known(c.field) ? c : undefined;
  }
}
