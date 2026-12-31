import type { Tx } from '../../store/index.ts';
import { ENDED_BY_ANSWER, type Ledger, NONE_VALUE, SAID_OF, isTheirWord } from '../ledger.ts';
import { SAID_DOSE, amountsIn, predicateKey, slug, valueKey } from '../predicates.ts';
import { careAsked, standing, overIn, unanswered } from '../retrieve/unsettled.ts';

import { backOn, recordPause } from '../pauses.ts';
import { isTombstoned } from '../tombstones.ts';
import type { Fact, NewFact } from '../types.ts';
import {
  type Group,
  type Placed,
  type Pending,
  type Result,
  type Said,
  apply,
  factOf,
  finish,
  isRefused,
  keep,
  question,
  settled,
} from './apply.ts';
import {
  type Care,
  doseOf,
  inWords,
  isDoseSaid,
  isIn,
  isNamed,
  isOneName,
  isRowOf,
  isSameCare,
  mayBeRowOf,
  nameIn,
  saysDose,
  wholeAmount,
} from './care.ts';
import type { Decision } from './decide.ts';
import { isBorneOut } from './evidence.ts';
import { isOneSubject } from './matter.ts';
import { thingsOf } from './pointed.ts';

type Waiting = Extract<Pending, { do: 'care' }>;
type OfCare = Extract<Decision, { do: 'care' }>;

/** What becomes of the rows, as two readings that agree say it or as the owner taps it. */
export interface Act {
  /** Null: something is only over. */
  fact: NewFact | null;
  /** The rows that are over by it. */
  over: string[];
  /** Alternatives from one statement share a number on this card only. */
  group?: number;
}
interface Proposal extends Act {
  /** What the owner reads on its button. */
  label: string;
}
/** `ask`: the words can mean each of these. `words`: they change nothing, and the owner's sentence says it. */
type Plan =
  | { do: 'act'; act: Proposal }
  | { do: 'short'; ref: string }
  | { do: 'pause'; refs: string[]; until: string }
  | { do: 'ask'; acts: Proposal[]; refs?: string[] }
  | { do: 'words' | 'nothing' };

interface Scene {
  t: Tx;
  ledger: Ledger;
  g: Group;
  m: Said;
  /** What the bot had said last. */
  previous: string;
  d: OfCare;
}

const TEMPORARY = /\b(?:until|till|temporarily|for\s+\S+\s+(?:days?|weeks?|months?))\b/iu;
const MOST_BUTTONS = 4;
const ALL = 'All of these';
const NEITHER = 'Neither of these';
const NO = 'No, change nothing';

/** Writes all that was decided, in the caller's transaction. */
export function carryOut(
  t: Tx,
  ledger: Ledger,
  g: Group,
  decisions: readonly Decision[],
): { results: Result[]; dropped: number; placed: Placed[] } {
  const { results, dropped, placed } = apply(t, ledger, g, decisions);
  const last = g.messages.at(-1);
  const care = decisions.flatMap((d) => (d.do === 'care' ? [d] : []));
  let lost = 0;
  for (const all of Map.groupBy(care, (d) => d.from?.message ?? last?.id).values()) {
    const m = g.messages.find((x) => x.id === all[0]?.from?.message) ?? last;
    if (m === undefined) continue;
    try {
      const kept = t.savepoint(() => careSaid(t, ledger, g, all, m));
      results.push(...kept);
      for (const { from } of all)
        for (const { id } of kept) if (from?.place != null) placed.push({ id, place: from.place });
    } catch (e) {
      if (!isRefused(e)) throw e;
      lost += all.length;
    }
  }
  return { results, dropped: dropped + lost, placed };
}

/**
 * What the owner said in one message of medicines, allergies and illnesses. Where both readings say the same, and the name
 * and the dose stand in the owner's words, it is written at once. All else changes no row: the owner's sentence is kept as
 * it stands, and one card asks what is right.
 */
function careSaid(t: Tx, ledger: Ledger, g: Group, all: readonly OfCare[], m: Said): Result[] {
  const [first] = all;
  if (first === undefined) return [];
  const { said, previous } = first.second ?? { said: null, previous: '' };
  const scene = (d: OfCare): Scene => ({ t, ledger, g, m, previous, d });
  const left = [...(said ?? [])];
  // An extra, conflicting reading about the very same medicine also prevents an otherwise matching pair from acting.
  const competing = (c: Care): boolean => {
    const about = (x: Care) =>
      x.kind === c.kind && isOneSubject(x.whose, c.whose) && isOneName(x.name, c.name);
    const a = all.flatMap((d) => (d.care !== null && about(d.care) ? [d.care] : []));
    const b = (said ?? []).filter(about);
    return a.length !== b.length || a.some((x) => !b.some((y) => isSameCare(x, y)));
  };
  const results: Result[] = [];
  const open: { d: OfCare; plan: Plan }[] = [];
  for (const d of all) {
    const { care } = d;
    const at = care === null ? -1 : left.findIndex((x) => isSameCare(x, care));
    const [other] = at < 0 ? [] : left.splice(at, 1);
    const mine: Plan = care === null ? { do: 'ask', acts: [] } : planOf(scene(d), care);
    if (other === undefined || care === null || competing(care)) {
      open.push({ d, plan: mine });
      continue;
    }
    const theirs = planOf(scene(d), other);
    // A name alone confirms neither an imported dose nor either side of a question about it.
    if (mine.do === 'short' && theirs.do === 'short' && mine.ref === theirs.ref) {
      const { ref } = mine;
      const pending = unanswered(t, [ref]).some((q) => q.news?.predicate.endsWith(SAID_DOSE));
      if (!pending && !ledger.saidShort(t, ref).some((f) => isOneName(f.value, care.name))) {
        const predicate = predicateKey(care.kind, care.name);
        ledger.sayShort(t, ref, factOf(t, ledger, g, { ...d.base, predicate, value: care.name }, m));
      }
      results.push({ messageId: m.id, id: ref, status: 'known' });
      continue;
    }
    if (
      mine.do === 'pause' &&
      theirs.do === 'pause' &&
      mine.until === theirs.until &&
      sameRefs(mine.refs, theirs.refs)
    ) {
      for (const target of mine.refs) {
        recordPause(t, ledger, target, m, mine.until);
        results.push({ messageId: m.id, id: target, status: 'known' });
      }
      continue;
    }
    if (mine.do !== 'act' || theirs.do !== 'act' || asText(mine.act) !== asText(theirs.act)) {
      open.push({ d, plan: mine }, { d, plan: theirs });
      continue;
    }
    const id = perform(t, ledger, g, mine.act, m);
    if (id === null) open.push({ d, plan: mine });
    else {
      overtaken(t, ledger, [mine.act], id);
      const { fact, over } = mine.act;
      const isNew = ledger.read(t, id)?.source === m.id;
      // Only a renewed assertion of intake ends a pause on a retained row. A name alone says no such thing.
      if (!isNew && care.kind === 'medication' && care.is === 'now' && !isOneName(care.name, d.words.value))
        recordPause(t, ledger, id, m);
      const status = fact === null ? 'closed' : isNew ? 'saved' : 'known';
      results.push({ messageId: m.id, id: fact === null ? (over[0] ?? id) : id, status });
    }
  }
  // What only the second reading saw is as open as what only the first one did.
  for (const c of left) {
    const d =
      all.find(
        ({ care }) =>
          care !== null &&
          care.kind === c.kind &&
          isOneSubject(care.whose, c.whose) &&
          isOneName(care.name, c.name),
      ) ?? first;
    open.push({ d, plan: planOf(scene(d), c) });
  }
  const kept = ask(scene(first), open);
  return kept === null ? results : [...results, kept];
}

/** One card for all of a message that is open. Where nothing can be asked, the sentence alone is kept. */
function ask(s: Scene, open: readonly { d: OfCare; plan: Plan }[]): Result | null {
  const { t, ledger, g, m } = s;
  const said = open.filter(({ plan }) => plan.do !== 'nothing');
  if (said.length === 0) return null;
  // When two changes read alike (for example, two medicines known only to another bot),
  // ask for the name in chat. Never let one button silently pick the first row.
  const acts = new Map<string, Proposal | null>();
  const statements = [...new Set(said.map(({ d }) => d))];
  for (const { d, plan } of said) {
    for (const act of actsOf(plan)) {
      if (!changes(t, ledger, act)) continue;
      const old = acts.get(act.label);
      if (old === undefined) acts.set(act.label, { ...act, group: statements.indexOf(d) });
      else if (old !== null && asText(old) !== asText(act)) acts.set(act.label, null);
    }
  }
  const all = [...acts.values()].filter((act) => act !== null);
  const shown = all.slice(0, MOST_BUTTONS);
  const over = [
    ...new Set(
      said.flatMap(({ plan }) => [
        ...actsOf(plan).flatMap((a) => a.over),
        ...(plan.do === 'short' ? [plan.ref] : []),
        ...(plan.do === 'ask' || plan.do === 'pause' ? (plan.refs ?? []) : []),
      ]),
    ),
  ];
  const choices = Object.fromEntries(all.map(({ label, ...act }) => [label, act]));
  const words = [...new Set(said.map(({ d }) => d.words.value))].join(' ').slice(0, 500);
  const pause = said.some(
    ({ d }) => d.care?.is === 'pauses' || (d.care?.is === 'stops' && TEMPORARY.test(m.words)),
  );
  // Keep the sentence separate from the list of medicines. Its kind still lets a question find that side
  // when this bot alone knows it and cannot read the other side.
  const first = said[0]?.d ?? s.d;
  const kind = first.base.predicate.split('/')[0];
  const single = said.every(
    ({ d }) => d.base.predicate.split('/')[0] === kind && d.base.subject === first.base.subject,
  );
  // Recall needs the link even if the other bot cannot see the new amount. Forgetting
  // the old dose needs to distinguish an independent dose from the end of that medicine.
  const isDose =
    single &&
    kind === 'medication' &&
    amountsIn(words).length > 0 &&
    shown.length > 0 &&
    shown.every((a) => a.fact !== null);
  const about = isDose ? SAID_DOSE : single && kind ? '/' + kind : '';
  const predicate = `${SAID_OF}_${valueKey(words)}${about}`;
  const sentence = { ...first.words, value: words, predicate, of: standing(t, over) };
  const kept = keep(t, ledger, g, sentence, m);
  if (kept === null || g.threadId === '') return kept;
  if (shown.length === 0) {
    if (said.some((x) => x.plan.do !== 'words')) {
      question(
        t,
        ledger,
        g,
        pause
          ? `You said "${words.slice(0, 200)}". When should I record the pause as ending?`
          : `You said "${words.slice(0, 200)}". Which item did you mean?`,
        ['I’ll tell you in chat', NO],
        { do: 'care', options: {}, refs: over, beside: kept.id, messageId: m.id },
      );
    }
    return kept;
  }
  overtaken(t, ledger, all, kept.id, over);
  const options: Record<string, Act[]> = Object.fromEntries(shown.map(({ label, ...act }) => [label, [act]]));
  // Alternative readings of one statement are choices, even if they name different medicines.
  const separate =
    all.length > 1 &&
    areApart(all) &&
    said.every(({ plan }) => actsOf(plan).length <= 1) &&
    new Set(said.map(({ d }) => d)).size >= all.length;
  if (separate && shown.length === all.length) options[ALL] = Object.values(options).flat();
  const no = shown.length > 1 ? NEITHER : NO;
  const prompt = `You said: "${words.slice(0, 200)}". What is right?`;
  question(t, ledger, g, prompt, [...Object.keys(options), no], {
    ...{ do: 'care', options, refs: over, choices, separate, beside: kept.id, messageId: m.id },
  });
  return kept;
}
/** Whether each of these is about another thing, so that all of them can be right. */
const areApart = (acts: readonly Act[]): boolean => {
  const things = acts.map((a) =>
    JSON.stringify(a.fact === null ? a.over : [a.fact.subject, a.fact.predicate]),
  );
  const over = acts.flatMap((a) => a.over);
  return new Set(things).size === acts.length && new Set(over).size === over.length;
};
const changes = (t: Tx, ledger: Ledger, { fact, over }: Act): boolean =>
  over.length > 0 || (fact !== null && fact.validTo === undefined && !isThere(t, ledger, fact));
function isThere(t: Tx, ledger: Ledger, fact: NewFact): boolean {
  const row = ledger.inForce(t, fact);
  return (
    row !== null && isTheirWord(row) && !ledger.isHidden(t, row.id) && ledger.same(t, row.value, fact.value)
  );
}
const asText = ({ fact, over }: Act): string =>
  JSON.stringify([over, fact?.subject, fact?.predicate, fact?.value, fact?.validTo]);

/** What a statement comes to beside what is known. It picks a row only where no second one can be meant. */
function planOf(s: Scene, c: Care): Plan {
  if (c.is === 'asks') return { do: 'nothing' };
  const { t, ledger, g, m, previous } = s;
  if (c.is === 'maybe') return { do: 'words' };

  const all = ledger
    .ofKind(t, g, c.kind)
    .filter((f) => isOneSubject(f.subject, c.whose) && f.value !== NONE_VALUE);
  const rows = all.filter((f) => ledger.saidAt(t, f) <= m.at && f.source !== m.id);
  const temporary = c.is === 'pauses' || (c.is === 'stops' && TEMPORARY.test(m.words));
  const stated = isDoseSaid(c, m.words, previous);
  if (temporary || !stated) {
    const own = rows.filter((f) => !c.name || isRowOf(c, f));
    if (temporary && stated && c.kind === 'medication' && isMeant(s, c, rows)) {
      // A stop with an end is a pause even if both readings left out its schedule.
      const parts = m.words
        .split(/[;!\n]|\.(?=\s|$)|\s+(?:and|but)\s+/iu)
        .filter((part) => isDoseSaid(c, part, previous) && TEMPORARY.test(part));
      const end = parts.length === 1 ? /\b(?:until|till|for)\s+.+$/iu.exec(parts[0] ?? '')?.[0] : undefined;
      const until = end === undefined ? null : backOn(end, ledger.dayOf(t, m.at));
      const hit = c.amount ? own.filter((f) => saysDose(f, { amount: c.amount, schedule: '' })) : own;
      if (until !== null && hit.length && (!c.amount || hit.length === 1))
        return { do: 'pause', refs: hit.map((f) => f.id), until };
    }
    return { do: 'ask', acts: [], refs: own.map((f) => f.id) };
  }
  if (!isMeant(s, c, rows)) {
    const things = [...new Map(rows.map((f) => [nameIn(f).toLowerCase(), f])).values()];
    const [only] = things;
    if (
      only &&
      things.length === 1 &&
      !c.name &&
      !c.nameWords &&
      c.is === 'now' &&
      c.amount &&
      c.how === 'all' &&
      nameIn(only) &&
      amountsIn(nameIn(only)).length === 0
    )
      return planFor(s, { ...c, name: nameIn(only) }, rows);
    const each = things.flatMap((f) => actsOf(planFor(s, { ...c, name: nameIn(f), how: 'all' }, rows)));
    const isNew = isIn(c.name, `${m.words}\n${previous}`) && !things.some((f) => isRowOf(c, f));
    return { do: 'ask', acts: [...each, ...(isNew ? actsOf(planFor(s, c, rows)) : [])] };
  }
  // What they have said of it since stands.
  if (all.some((f) => f.source !== m.id && !rows.includes(f) && isRowOf(c, f))) return { do: 'nothing' };
  return planFor(s, c, rows);
}
const sameRefs = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
const actsOf = (p: Plan): Proposal[] => (p.do === 'act' ? [p.act] : p.do === 'ask' ? p.acts : []);

/**
 * Whether the words can only mean this thing and this person: they name it, or the bot had just named it and no other one
 * that is known, or no other one is known at all.
 */
function isMeant({ m, previous }: Scene, c: Care, rows: readonly Fact[]): boolean {
  if (c.name === '') return false;
  // The person is compared between readings. Their stored name need not be literal (for example, a family name).
  if (isNamed(c, m.words)) return true;
  if (c.nameWords !== '') return false;
  const others = rows.filter((f) => !isRowOf(c, f));
  return c.only && isIn(c.name, previous)
    ? !others.some((f) => isIn(nameIn(f), previous))
    : others.length === 0 && rows.length > 0;
}

function planFor(s: Scene, c: Care, rows: readonly Fact[]): Plan {
  const isBare = c.amount === '' && c.schedule === '';
  const own = rows.filter((f) => isRowOf(c, f));
  const near = rows.filter((f) => mayBeRowOf(c, f));
  const exact = own.filter((f) => saysDose(f, c));
  if (c.is === 'stops' || c.is === 'denies' || c.is === 'past') {
    const hit = isBare ? own : exact;
    if (c.is === 'past' && hit.length === 0) return { do: 'act', act: writes(s, c) };
    if (c.is === 'stops' && hit.length > 0) return { do: 'act', act: ends(s, hit, own) };
    // That it was so before, or is not this dose, only says of a row with it that it may be wrong.
    const may = c.is === 'stops' ? [...own, ...near] : hit;
    return may.length === 0 ? { do: 'words' } : { do: 'ask', acts: may.map((f) => ends(s, [f], may)) };
  }
  // Two doses in one breath are two, and neither takes the place of the other.
  const before = own;
  if (
    !c.amount &&
    c.schedule &&
    own.some((f) => {
      const dose = doseOf(f);
      return dose.amount
        ? !wholeAmount(f.value, dose.amount)
        : /\p{N}|\b(?:tablets?|pills?|drops?|mg|ml|mcg|units?)\b/iu.test(dose.schedule);
    })
  )
    return { do: 'ask', acts: [], refs: own.map((f) => f.id) };
  if (exact.length > 1 && c.how === 'all' && !isBare) {
    return {
      do: 'ask',
      refs: own.map((f) => f.id),
      acts: exact
        .filter((f) => isTheirWord(f))
        .map((f) =>
          again(
            s,
            c,
            f,
            own.filter((x) => x.id !== f.id),
          ),
        ),
    };
  }
  // A complete replacement stands on the owner's words alone. An incomplete one must not inherit imported details.
  const imported = own.filter((f) => !isTheirWord(f));
  if (c.kind === 'medication' && imported.length > 0) {
    if (isBare) {
      const [row] = imported;
      if (amountsIn(s.d.words.value).length > 0) return { do: 'ask', acts: [], refs: own.map((f) => f.id) };
      if (row === undefined || own.length !== 1 || !isNamed(c, s.m.words)) return { do: 'nothing' };
      return { do: 'short', ref: row.id };
    }
    if (c.how === 'all' && c.amount && c.schedule && own.length === 1 && near.length === 0)
      return { do: 'act', act: writes(s, c, imported[0]) };
    if (
      imported.some((f) => {
        const stored = doseOf(f);
        return (
          !saysDose(f, c) || (!c.amount && stored.amount !== '') || (!c.schedule && stored.schedule !== '')
        );
      })
    ) {
      return { do: 'ask', acts: own.map((f) => writes(s, c, f)) };
    }
  }
  const [is] = exact;
  if (is !== undefined) {
    const stored = doseOf(is);
    if (!mayCarry(s, is) && ((!c.amount && stored.amount) || (!c.schedule && stored.schedule))) {
      return { do: 'act', act: writes(s, c, is) };
    }
    const rivals = c.how === 'all' && !isBare ? before.filter((f) => f.id !== is.id) : [];
    return { do: 'act', act: again(s, c, is, rivals) };
  }
  if (before.length === 0 && near.length === 0) return { do: 'act', act: writes(s, c) };
  const [row, ...more] = before;
  const instead = [...before, ...near].map((f) => writes(s, c, f));
  if (c.how === 'beside') return { do: 'act', act: writes(s, c, undefined, before.length > 0) };
  const isFirstDose = row !== undefined && inWords(doseOf(row)) === '';
  if (row !== undefined && more.length === 0 && near.length === 0 && (c.how === 'all' || isFirstDose))
    return { do: 'act', act: writes(s, c, row) };
  return { do: 'ask', acts: [...instead, ...(c.how === 'all' ? [] : [writes(s, c, undefined, true)])] };
}
const capital = (text: string): string => `${text[0]?.toUpperCase() ?? ''}${text.slice(1)}`;
function thingOf({ whose, kind, name }: Care): string {
  const own = whose === 'owner' ? '' : `${whose}'s `;
  return capital(kind === 'allergic_to' ? `${own === '' ? 'the ' : own}allergy to ${name}` : `${own}${name}`);
}
// Inherited details must be the owner's own and visible to everyone who will read this statement.
function mayCarry({ g, d }: Scene, row: Fact): boolean {
  const to = row.knownTo;
  return (
    isTheirWord(row) &&
    (to === null ||
      (to.includes(g.bot) && d.base.knownTo !== null && d.base.knownTo.every((bot) => to.includes(bot))))
  );
}
/** `instead`: the row whose place it takes. */
function writes(s: Scene, c: Care, instead?: Fact, isAlso = false): Proposal {
  const { t, ledger, g, m, d } = s;
  const was = instead === undefined ? undefined : doseOf(instead);
  // Only a reading that has all of the intake in mind comes here with a row and no time of day.
  const inherited = instead !== undefined && mayCarry(s, instead) ? was : undefined;
  const dose = {
    amount: c.amount || (inherited?.amount ?? ''),
    schedule: c.schedule || (inherited?.schedule ?? ''),
  };
  // "Peanuts, badly" says more than the name does.
  const own = d.base.quote;
  const isOwn =
    own !== '' &&
    isOneName(c.name, d.care?.name ?? '') &&
    amountsIn(own).length === 0 &&
    isBorneOut(m.words, own, WHOLE, ledger.dayOf(t, m.at));
  const value = inWords(dose) || (isOwn ? own : c.name);
  const predicate = predicateKey(`${c.kind}/${slug(c.name)}`, value);
  const base = { ...d.base, subject: instead?.subject ?? c.whose, predicate, value, past: c.is === 'past' };
  const fact: NewFact = { ...factOf(t, ledger, g, base, m), alone: true };
  if (instead === undefined || was === undefined) {
    const label = inWords(dose) === '' ? thingOf(c) : `${thingOf(c)}: ${value}${isAlso ? ' as well' : ''}`;
    return { fact, over: [], label };
  }
  const { kind, scope, space, sensitive } = instead;
  const [{ thing, isKnown } = { thing: '', isKnown: false }] = thingsOf([instead], g.bot);
  const before = isKnown && isTheirWord(instead) ? inWords(was) : '';
  return {
    fact: {
      ...{ ...fact, kind, scope, space, sensitive, instead: instead.id },
      ...audienceOf(s, c, instead, fact),
    },
    over: [instead.id],
    label: isKnown
      ? `${thingOf(c)}: ${before === '' ? '' : `${before} → `}${value}`
      : `${capital(thing)}: ${inWords(c)}`,
  };
}
const WHOLE = { at: null, place: null };
/** An amount alone does not share a name or time of day supplied only by the earlier row. */
function audienceOf(
  { g, m }: Scene,
  c: Care,
  row: Fact,
  fact: NewFact,
): Pick<NewFact, 'knownTo' | 'knownBy'> {
  if (fact.knownBy === 'owner') return { knownTo: fact.knownTo, knownBy: fact.knownBy };
  if (row.knownTo !== null && !row.knownTo.includes(g.bot)) {
    if (!isNamed(c, m.words)) return { knownTo: row.knownTo, knownBy: row.knownBy };
    if (row.knownBy === 'owner' || (c.schedule === '' && doseOf(row).schedule !== ''))
      return { knownTo: [g.bot], knownBy: 'owner' };
  }
  return { knownTo: row.scope.startsWith('space:') ? fact.knownTo : null, knownBy: fact.knownBy };
}
/** It says what a row says already. */
function again(s: Scene, c: Care, row: Fact, rivals: readonly Fact[]): Proposal {
  const { t, ledger, g, m, d } = s;
  const { kind, scope, space, subject, predicate, value, sensitive } = row;
  const base = { ...d.base, subject, predicate, value };
  const fact = { ...factOf(t, ledger, g, base, m), kind, scope, space, sensitive, alone: true as const };
  const [{ thing, isKnown } = { thing: '', isKnown: false }] = thingsOf([row], g.bot);
  const label = isKnown ? `${capital(thing)}: only ${inWords(doseOf(row))}` : capital(thing);
  return { fact: { ...fact, ...audienceOf(s, c, row, fact) }, over: rivals.map((f) => f.id), label };
}
/** `among`: where another one has the same name, the dose tells them apart. */
function ends({ g }: Scene, rows: readonly Fact[], among: readonly Fact[]): Proposal {
  const all = thingsOf(among, g.bot).flatMap((x) => (rows.includes(x.row) ? [x.thing] : []));
  return { fact: null, over: rows.map((f) => f.id), label: `${capital(all.join(', '))} is over` };
}

/**
 * Writes it, each end with its line and an undo. Null where one of its rows has changed since. `isTap`: the owner has
 * chosen it on a card, so nothing brings a row back when their words are forgotten.
 */
export function perform(
  t: Tx,
  ledger: Ledger,
  g: Pick<Group, 'threadId' | 'bot'>,
  { fact, over }: Act,
  m: Pick<Said, 'id' | 'runId' | 'at'>,
  isTap = false,
): string | null {
  const rows = standing(t, over);
  if (rows.length < over.length) return null;
  const kept = fact === null ? null : ledger.write(t, fact).id;
  let last = kept;
  for (const row of rows) {
    const isReplaced = kept !== null && ledger.read(t, row.id)?.validTo !== null;
    const end = isReplaced ? kept : finish(t, ledger, row, m);
    if (isReplaced) ledger.tie(t, row.id, kept);
    if (!isTap) ledger.audit(t, { op: ENDED_BY_ANSWER, target: row.id, after: end, origin: 'system' });
    settled(t, ledger, g, row, end);
    last ??= end;
  }
  return last;
}
/** An older card about the same thing has its answer, or a newer card asks it now. Its sentence gives way. */
function overtaken(t: Tx, ledger: Ledger, done: Act[], by: string, asking?: string[]): void {
  const over = asking ?? done.flatMap((a) => a.over);
  for (const q of careAsked(t)) {
    const acts = Object.values(choicesOf(q.pending));
    const refs = overIn(q.pending);
    const matches = (a: Act) => done.some((b) => sameThing(a, b));
    if (!acts.some(matches) && !refs.some((id) => over.includes(id))) continue;
    // Another question settles nothing. It replaces an older card only when it covers all of it.
    if (asking && (!acts.every(matches) || !refs.every((id) => over.includes(id)))) continue;
    if (q.isOpen) t.updateCard(q.cardId, { state: 'superseded' });
    ledger.audit(t, { op: 'answered', target: q.cardId, origin: 'system' });
    if (q.pending.beside === by) continue;
    if (asking) givesWay(t, ledger, q.pending.beside, [{ fact: null, over: refs }], [by]);
    else settleCare(t, ledger, q.threadId, q.pending, done, [by]);
  }
}
function sameThing(a: Act, b: Act): boolean {
  return (
    a.over.some((id) => b.over.includes(id)) ||
    (a.fact !== null &&
      b.fact !== null &&
      isOneSubject(a.fact.subject, b.fact.subject) &&
      a.fact.space === b.fact.space &&
      a.fact.predicate.split('/')[0] === b.fact.predicate.split('/')[0] &&
      isOneName(nameIn(a.fact), nameIn(b.fact)))
  );
}
function choicesOf(p: Waiting): Record<string, Act> {
  return (
    p.choices ??
    Object.fromEntries(
      Object.entries(p.options).flatMap(([label, acts]) =>
        acts.length === 1 && acts[0] !== undefined ? [[label, acts[0]]] : [],
      ),
    )
  );
}
/** Choosing one of several independent changes leaves a single question for the rest. */
export function settleCare(
  t: Tx,
  ledger: Ledger,
  threadId: string,
  p: Waiting,
  done: Act[],
  by: string[],
): void {
  const choices = Object.entries(choicesOf(p));
  // The card may have been withdrawn since it was asked. Do not reconstruct labels from a
  // forgotten row, even for an alternative (such as "as well") that would not itself end the row.
  const live = new Set(standing(t, overIn(p)).map((f) => f.id));
  const removed = choices.filter(
    ([, a]) =>
      done.some((b) => sameThing(a, b)) ||
      a.over.some((id) => !live.has(id)) ||
      (a.fact !== null && isTombstoned(t, a.fact, a.fact.saidAt ?? a.fact.validFrom)),
  );
  const groups = new Set(removed.flatMap(([, a]) => (a.group === undefined ? [] : [a.group])));
  const independent = p.separate ?? Object.hasOwn(p.options, ALL);
  const left = choices.filter(
    (entry) =>
      !removed.includes(entry) && (entry[1].group === undefined ? independent : !groups.has(entry[1].group)),
  );
  const row = ledger.read(t, p.beside);
  const unlabelled = [...live].filter(
    (id) => !choices.some(([, a]) => a.over.includes(id)) && !done.some((a) => a.over.includes(id)),
  );
  const refs = [...new Set([...unlabelled, ...left.flatMap(([, a]) => a.over)])];
  const hidden = unlabelled.length > 0;
  if ((left.length > 0 || hidden) && row !== null && threadId !== '' && !ledger.isHidden(t, row.id)) {
    for (const id of overIn(p)) if (!refs.includes(id)) ledger.untie(t, id, p.beside);
    const options = Object.fromEntries(left.slice(0, MOST_BUTTONS).map(([label, a]) => [label, [a]]));
    question(
      t,
      ledger,
      { threadId, labels: row.labels },
      left.length ? 'Which other change should I keep?' : 'What other change did you mean?',
      left.length ? [...Object.keys(options), NO] : ['I’ll tell you in chat', NO],
      {
        ...p,
        choices: Object.fromEntries(left),
        refs,
        options,
        separate: areApart(left.map(([, a]) => a)),
      },
    );
    return;
  }
  givesWay(t, ledger, p.beside, [{ fact: null, over: overIn(p) }], by);
}
/** The sentence that stood beside the rows has done its work: it is told neither as a doubt nor as an earlier value. */
export function givesWay(
  t: Tx,
  ledger: Ledger,
  sentence: string,
  acts: readonly Act[],
  by: readonly string[],
): void {
  for (const id of acts.flatMap((a) => a.over)) ledger.untie(t, id, sentence);
  ledger.giveWay(t, sentence, by);
}
