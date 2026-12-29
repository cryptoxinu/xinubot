import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import { putNotice } from '../../engine/health.ts';
import { putQuestion } from '../../gateway/asked.ts';
import type { Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { withIsoDays } from '../dates.ts';
import { choicesOf, thingsOf } from './pointed.ts';
import { ENDED_BY_ANSWER, type Ledger, NONE_VALUE, isTheirWord } from '../ledger.ts';
import { amountsIn, secondOf, withAmount } from '../predicates.ts';
import { holds, plain } from '../tombstones.ts';
import type { Audience, Fact, Key, NewFact } from '../types.ts';
import type { Decision, Statement } from './decide.ts';
import { isCared, isKnownDose, isKnownOf, isNameIn, isOtherThing } from './matter.ts';
import type { Place } from './phrases.ts';
import { unanswered } from '../retrieve/unsettled.ts';

export interface Said {
  id: string;
  /** Empty for what was written by hand. */
  runId: string;
  words: string;
  at: number;
}
/** The words of one turn, or those of a session that are read a second time. */
export interface Group {
  threadId: string;
  bot: string;
  space: string;
  messages: readonly Said[];
  /** The bot's message whose promise may be in it. */
  previousId: string | null;
  /** Of the thread as it is now. */
  labels: Labels;
}
export interface Result {
  messageId: string;
  id: string;
  status: 'saved' | 'known' | 'closed' | 'asked' | 'waiting';
}

/** What a reading has made of the words at a place, in the words of its group. */
export interface Placed {
  id: string;
  place: Place;
}

/** What waits for one word of the owner. The options of its card are the keys. */
export type Pending =
  | { do: 'replace'; fact: NewFact; messageId: string }
  | { do: 'audience'; options: Record<string, string>; to: Audience; messageId: string }
  | { do: 'forget'; options: Record<string, string>; messageId: string }
  /** Which of these is over. */
  | { do: 'over'; options: Record<string, string[]>; messageId: string }
  /**
   * A new value, of one of these or of something new. `beside`: the row that holds it until the owner has said. `over`: the
   * option by which the first thing is over and this one is another.
   */
  | {
      do: 'amend';
      options: Record<string, string>;
      fact: NewFact;
      beside: string;
      over?: string;
      messageId: string;
    }
  /** A preference that several bots needed: the pages it goes to, by what the owner taps. */
  | { do: 'sheet'; options: Record<string, string[]>; ref: string };

/**
 * Writes what was decided, in the caller's transaction. A secret, a forgotten thing of the bot and a guess that would
 * replace what is known are passed over; nothing of that is an error to the owner. What is to be forgotten, or told to
 * more or fewer bots, is not of this part.
 */
export function apply(
  t: Tx,
  ledger: Ledger,
  g: Group,
  decisions: readonly Decision[],
): { results: Result[]; dropped: number; placed: Placed[] } {
  const results: Result[] = [];
  const placed: Placed[] = [];
  const asked = new Set<string>();
  let dropped = 0;
  const last = g.messages.at(-1);
  if (last === undefined) return { results, dropped, placed };
  // Each message by its own day: "tomorrow" is another one a day later.
  const dated = g.messages.map((m) => {
    const day = ledger.dayOf(t, m.at);
    return { m, day, words: plain(withIsoDays(m.words, day)) };
  });
  const sourceOf = (d: Decision, quote: string): Said =>
    g.messages.find((m) => m.id === d.from?.message) ??
    dated.find((x) => holds(x.words, plain(withIsoDays(quote, x.day))))?.m ??
    last;

  const write = (d: Decision, go: () => Result | null): void => {
    try {
      const r = t.savepoint(go);
      if (r === null) dropped++;
      else {
        results.push(r);
        const place = d.from?.place ?? null;
        if (place !== null && KEPT.has(r.status)) placed.push({ id: r.id, place });
      }
    } catch (e) {
      if (!(e instanceof XinuError) || !['invalid_argument', 'conflict', 'not_found'].includes(e.code))
        throw e;
      dropped++;
    }
  };
  // One card for a message, and none where there is no talk to put it in. What may be over goes first, with every row that
  // it is said of. What no card can ask about is kept beside its row, so that recall tells of both.
  // What the owner's own words have settled needs no card.
  const all = decisions.flatMap((d) => (d.do === 'over' ? [{ d, m: sourceOf(d, d.statement.quote) }] : []));
  const [ended, overs] = [true, false].map((is) => all.filter((x) => isSettled(x.d) === is)) as [
    typeof all,
    typeof all,
  ];
  for (const { d, m } of ended) write(d, () => areOver(t, ledger, g, d.refs, m));
  for (const same of Map.groupBy(overs, ({ m }) => m.id).values()) {
    const [first] = same;
    if (first === undefined) continue;
    const { d, m } = first;
    const refs = [...new Set(same.flatMap((x) => x.d.refs))];
    if (g.threadId === '') for (const x of same) write(x.d, () => keep(t, ledger, g, x.d.statement, m));
    else {
      asked.add(m.id);
      write(d, () => whichIsOver(t, ledger, g, refs, m));
    }
  }
  for (const d of decisions) {
    if (d.do !== 'keep' && d.do !== 'which') continue;
    const statement = d.do === 'which' ? d.statement : d;
    const m = sourceOf(d, statement.quote);
    if (d.do === 'which' && isSettled(d)) write(d, () => change(t, ledger, g, d, m));
    else if (d.do === 'keep' || asked.has(m.id) || g.threadId === '')
      write(d, () => keep(t, ledger, g, statement, m));
    else {
      asked.add(m.id);
      write(d, () => which(t, ledger, g, d, m));
    }
  }
  return { results, dropped, placed };
}
const isSettled = (d: Extract<Decision, { do: 'which' | 'over' }>): boolean =>
  (d.statement.settled ?? []).length > 0;
const KEPT: ReadonlySet<Result['status']> = new Set(['saved', 'known', 'closed']);

/** Parts of what a row says, each as a row of its own. Null, and none of them, when the ledger does not take one. */
export function keepParts(
  t: Tx,
  ledger: Ledger,
  row: Fact,
  parts: readonly Pick<Fact, 'predicate' | 'value'>[],
): string[] | null {
  const { kind, scope, space, subject, origin, labels, sensitive, knownTo, knownBy, unsure, validFrom } = row;
  const as = { kind, scope, space, subject, origin, labels, sensitive, knownTo, knownBy, unsure, validFrom };
  try {
    return t.savepoint(() =>
      parts.map((part) => ledger.write(t, { ...as, ...part, source: row.source ?? '' }).id),
    );
  } catch (e) {
    if (!(e instanceof XinuError) || !['invalid_argument', 'conflict'].includes(e.code)) throw e;
    return null;
  }
}

/** A promise stays findable, and anything else is followed by a row that says it is over. */
export function finish(t: Tx, ledger: Ledger, row: Fact, m: Pick<Said, 'id' | 'runId' | 'at'>): string {
  if (row.kind !== 'promise') return ledger.write(t, isOver(row, m)).id;
  ledger.close(t, row.id, 'owner');
  return row.id;
}
/** The owner has said that these are over: each ends as by a tap, with its line and an undo. */
function areOver(t: Tx, ledger: Ledger, g: Group, refs: readonly string[], m: Said): Result | null {
  const rows = standing(t, ledger, refs, m);
  for (const row of rows) {
    const end = finish(t, ledger, row, m);
    ledger.audit(t, { op: ENDED_BY_ANSWER, target: row.id, after: end, origin: 'system' });
    settled(t, ledger, g, row, end);
  }
  const [first] = rows;
  return first === undefined ? null : { messageId: m.id, id: first.id, status: 'closed' };
}
/** The new amount in the row that it is said of. */
const amended = (row: Fact, f: NewFact): NewFact => ({
  ...f,
  ...{ kind: row.kind, scope: row.scope, space: row.space, subject: row.subject, predicate: row.predicate },
  ...{ value: withAmount(row.value, f.value) ?? f.value, sensitive: row.sensitive },
  ...(row.due === null ? {} : { due: row.due }),
  knownTo: row.scope.startsWith('space:') ? f.knownTo : null,
});
/** A new amount takes the place of the one that a row has. `beside`: the row that holds it as it was said. */
export function amend(
  t: Tx,
  ledger: Ledger,
  g: Pick<Group, 'threadId' | 'bot'>,
  { row, beside, fact }: { row: Fact; beside: Fact; fact: NewFact },
  m: Pick<Said, 'id' | 'runId' | 'at'>,
): string {
  const kept = ledger.write(t, { ...amended(row, fact), instead: row.id });
  ledger.tie(t, row.id, kept.id);
  // What stands beside it may say just that already.
  ledger.end(t, beside.id, kept.id);
  // It says the same in fewer words, so it is no earlier value of it.
  if (beside.id !== kept.id) ledger.untie(t, row.id, beside.id);
  // One about somebody else is not replaced by it, and over all the same.
  if (beside.id !== kept.id && ledger.read(t, beside.id)?.validTo === null) finish(t, ledger, beside, m);
  if (ledger.read(t, row.id)?.supersededBy === kept.id) settled(t, ledger, g, row, kept.id, fact, beside);
  return kept.id;
}
/**
 * An end about health is told in one line under the talk, with an undo. `fact`: what the owner was asked about, for when
 * they take their answer back, and `stood`: the row that held it until then, whatever that was about.
 */
export function settled(
  t: Tx,
  ledger: Ledger,
  g: Pick<Group, 'threadId' | 'bot'>,
  row: Fact,
  by: string,
  fact?: NewFact,
  stood?: Fact,
): void {
  const now = ledger.read(t, by);
  if (!isCared(row.predicate) || now === null || now.id === row.id || g.threadId === '') return;
  const card = putNotice(t, {
    ...{ code: SETTLED, threadId: g.threadId, actions: ['undo', 'ack'], labels: row.labels },
    text: lineOfHealth(row, now, g.bot),
  });
  const after = JSON.stringify({
    was: row.id,
    now: now.id,
    ...(fact === undefined ? {} : { fact }),
    ...(stood === undefined || stood.id === now.id ? {} : { stood: stood.id }),
  });
  ledger.audit(t, { op: 'settled', target: card ?? '', after, origin: 'system' });
}
function lineOfHealth(row: Fact, now: Fact, bot: string): string {
  const [{ thing, isKnown } = { thing: '', isKnown: false }] = thingsOf([row], bot);
  if (!isKnown && now.value !== NONE_VALUE) return `Changed: ${thing}.`;
  const name = `${thing[0]?.toUpperCase() ?? ''}${thing.slice(1)}`;
  if (!isNewAmount(row, now)) return `${name} is over.`;
  // The same dose at another time.
  const [is, was] = amountOf(now) === amountOf(row) ? [now.value, row.value] : [amountOf(now), amountOf(row)];
  return `${name}: ${was ?? ''} before, ${is ?? ''} now.`;
}
export const SETTLED = 'memory_settled';
/**
 * The undo of that line: the row holds again as it was. What took its place stands beside it, and of health the owner is
 * asked again, as only they can say how the two go together.
 */
export function unsettle(t: Tx, ledger: Ledger, cardId: string): void {
  const row = t.prepare("SELECT after FROM memory_audit WHERE op = 'settled' AND target = ?").get([cardId]);
  if (row === undefined) throw new XinuError('not_found', 'this card takes nothing back');
  const { was, now, fact, stood } = JSON.parse(String(row['after'])) as {
    was: string;
    now: string;
    fact?: NewFact;
    stood?: string;
  };
  const { back, beside } = ledger.restore(t, was, now, stood);
  if (beside !== null) ledger.tie(t, back, beside);
  const [old, news] = [ledger.read(t, back), beside === null ? null : ledger.read(t, beside)];
  const card = t.prepare('SELECT thread_id FROM cards WHERE id = ?').get([cardId]);
  const thread = t
    .prepare('SELECT id, bot, labels FROM threads WHERE id = ?')
    .get([String(card?.['thread_id'])]);
  if (old === null || news === null || fact === undefined || !isCared(old.predicate) || thread === undefined)
    return;
  const g = {
    threadId: String(thread['id']),
    bot: String(thread['bot']),
    labels: JSON.parse(String(thread['labels'])) as Labels,
  };
  isChangeOf(t, ledger, g, { fact, rows: [old], beside: news, messageId: fact.source });
}
const isOver = (row: Fact, m: Pick<Said, 'id' | 'runId' | 'at'>): NewFact => ({
  ...{ ...sameKey(row), kind: 'fact', space: row.space, value: NONE_VALUE, validFrom: m.at },
  ...{ origin: 'owner', labels: NONE, sensitive: row.sensitive, knownTo: row.knownTo, knownBy: 'rule' },
  ...{ unsure: false, source: m.id, instead: row.id },
  ...(m.runId === '' ? {} : { runId: m.runId }),
});
const sameKey = ({ scope, subject, predicate }: Key): Key => ({ scope, subject, predicate });

/**
 * Keeps one thing that the owner said. The rows that it speaks of stay beside it, tied to it: only those end of which
 * the owner's words themselves say that they are over.
 */
function keep(t: Tx, ledger: Ledger, g: Group, s: Statement, m: Said): Result | null {
  // What is only considered stands against nothing.
  const of = (s.unsure ? [] : s.of)
    .flatMap((f) => ledger.current(t, f.id) ?? [])
    .filter((f) => !ledger.isHidden(t, f.id));
  const next = factOf(t, ledger, g, s, m);
  const there = of[0] ?? (s.isEnd === true ? null : ledger.matching(t, next));
  const same = there !== null && ledger.same(t, there.value, s.value);
  const other = there !== null && !same && !ledger.isHidden(t, there.id) && ledger.saidAt(t, there) <= m.at;
  // A guess neither changes a value nor confirms one that a forget brought back.
  if (s.unsure && !s.past && (other || same)) return null;
  if (s.byBot && (g.labels.untrusted || g.previousId === null)) return null;
  if (there !== null && !same && !ledger.isHidden(t, there.id) && saysLess(s, there)) {
    // What they had said of it before may say as much already.
    if (!isAsKnown(s, ledger.saidShort(t, there.id))) ledger.sayShort(t, there.id, next);
    return { messageId: m.id, id: there.id, status: 'known' };
  }
  const starts = s.starts === undefined ? {} : { from: s.starts };
  // "It is over" is history itself once the owner has said the thing anew.
  const isStale = s.isEnd === true && of.length > 0 && of.every((f) => ledger.saidAt(t, f) > m.at);
  const fact = {
    ...{ ...next, beside: of.map((f) => f.id), ...starts },
    ...(isStale ? { validTo: m.at } : {}),
  };
  // What was said after these words stands.
  const over = of.filter((f) => s.settled?.includes(f.id) === true && ledger.saidAt(t, f) <= m.at);
  const instead = s.isEnd === true ? undefined : over[0];
  const kept = ledger.write(t, instead === undefined ? fact : { ...fact, instead: instead.id });
  for (const f of over) {
    if (f.id === kept.id) continue;
    const isOpen = ledger.read(t, f.id)?.validTo === null;
    const end = isOpen ? finish(t, ledger, f, m) : kept.id;
    // For when the owner has what they said here forgotten: then it was no end of these.
    ledger.audit(t, { op: ENDED_BY_ANSWER, target: f.id, after: kept.id, origin: 'system' });
    settled(t, ledger, g, f, end, isOpen ? undefined : fact);
  }
  const isClosed = s.isEnd === true && over.length > 0;
  const status = { applied: 'saved', duplicate: 'known', queued: 'waiting' } as const;
  return { messageId: m.id, id: kept.id, status: isClosed ? 'closed' : status[kept.status] };
}

const isAsKnown = ({ subject, predicate, quote }: Statement, rows: readonly Fact[]): boolean => {
  const said = { subject, predicate, value: quote };
  return isKnownOf(said, rows) || isKnownDose(said, rows);
};
/** "I take ramipril", where an import had its dose: that is not their word, and must not be lost by it either. */
const saysLess = (s: Statement, there: Fact): boolean =>
  !(s.byBot || s.unsure || s.past || s.isEnd === true || (s.settled ?? []).length > 0) &&
  isCared(s.predicate) &&
  !isTheirWord(there) &&
  isAsKnown(s, [there]);

function factOf(t: Tx, ledger: Ledger, g: Group, s: Statement, m: Said): NewFact {
  const until = s.until === undefined ? m.at : ledger.startOf(t, s.until);
  const since = s.since === undefined ? Math.min(m.at, until) : ledger.startOf(t, s.since);
  return {
    ...{ kind: s.kind, scope: s.scope, space: s.space, subject: s.subject, predicate: s.predicate },
    ...{ value: s.value, validFrom: since, sensitive: s.sensitive, unsure: s.unsure },
    ...(since === m.at ? {} : { saidAt: m.at }),
    ...(m.runId === '' ? {} : { runId: m.runId }),
    ...{ knownTo: s.knownTo, knownBy: s.knownBy },
    ...(s.reason === undefined ? {} : { reason: s.reason }),
    ...(s.due === undefined ? {} : { due: s.due }),
    ...(s.past ? { validTo: Math.max(since, until) } : {}),
    ...(s.byBot
      ? { origin: 'agent' as const, labels: g.labels, source: g.previousId ?? m.id, direct: true as const }
      : { origin: 'owner' as const, labels: NONE, source: m.id }),
  };
}

type Which = Extract<Decision, { do: 'which' }>;
/** The owner's words say themselves what they change: the same as by a tap, and no question. */
function change(t: Tx, ledger: Ledger, g: Group, d: Which, m: Said): Result | null {
  const [row, ...more] = standing(t, ledger, d.statement.settled ?? [], m);
  const fact = { ...factOf(t, ledger, g, d.statement, m), value: d.value };
  if (row === undefined || more.length > 0 || isInstead(row, fact)) return keep(t, ledger, g, d.statement, m);
  const kept = keep(t, ledger, g, { ...d.statement, of: [], settled: [] }, m);
  const beside = kept === null ? null : ledger.read(t, kept.id);
  if (beside === null) return kept;
  const id = amend(t, ledger, g, { row, beside, fact }, m);
  ledger.audit(t, { op: ENDED_BY_ANSWER, target: row.id, after: id, origin: 'system' });
  return { messageId: m.id, id, status: 'saved' };
}
/** "It is 10 mg now", and nothing says of what: it is kept beside what is known, and the owner says what it changes. */
function which(t: Tx, ledger: Ledger, g: Group, d: Which, m: Said): Result | null {
  const said = saidAgain(t, ledger, g, d, m);
  if (said !== null) return { messageId: m.id, id: said.id, status: 'known' };
  const rows = standing(t, ledger, d.refs, m);
  const kept = keep(t, ledger, g, rows.length === 0 ? d.statement : { ...d.statement, of: [] }, m);
  const beside = kept?.status === 'saved' ? ledger.read(t, kept.id) : null;
  if (beside === null) return kept;
  // One that said the same, as a bot or an import had it, is their own word now: nothing has changed of it.
  const others = rows.filter(
    (f) => !(ledger.read(t, f.id)?.supersededBy === beside.id && ledger.same(t, f.value, beside.value)),
  );
  if (others.length === 0) return kept;
  const fact = { ...factOf(t, ledger, g, d.statement, m), value: d.value };
  isChangeOf(t, ledger, g, { fact, rows: others, beside, messageId: m.id });
  return kept;
}
function isChangeOf(
  t: Tx,
  ledger: Ledger,
  g: Pick<Group, 'threadId' | 'bot' | 'labels'>,
  o: { fact: NewFact; rows: readonly Fact[]; beside: Fact; messageId: string },
): void {
  const { fact, rows, beside, messageId } = o;
  const [name] = Object.keys(choicesOf(rows, g.bot));
  const second = secondOf(beside.predicate).replaceAll('_', ' ');
  const what = second === '' ? beside.value : `${second}, ${fact.value}`;
  const prompt =
    rows.length === 1
      ? `"${what}": is that instead of "${name ?? ''}"?`
      : `Is "${what}" a change of one of these?`;
  const isOne = rows.length === 1;
  // A button says what it does, and not only what it is about.
  const says = thingsOf(rows, g.bot).map(({ thing, row, isKnown }): [string, string] => {
    const isDose = isNewAmount(row, fact);
    const doses = `${amountOf(fact) ?? ''} instead of ${amountOf(row) ?? ''}`;
    if (isDose && isKnown) return [isOne ? `Yes, ${doses}` : `${thing}: ${doses}`, row.id];
    return [isDose ? `It changes ${thing}` : overOf(thing, isOne), row.id];
  });
  // "With breakfast I take 10 mg" can be a new dose of the one that is known, or another medicine.
  const [only] = isOne ? thingsOf(rows, g.bot) : [];
  const isEither =
    only !== undefined &&
    isNewAmount(only.row, fact) &&
    isOtherThing(beside, only.row) &&
    !isNameIn(only.row, beside);
  const over = isEither ? overOf(only.thing, isOne) : undefined;
  const all = [...says, ...(over === undefined ? [] : [[over, only?.row.id ?? ''] as [string, string]])];
  question(t, ledger, g, prompt, [...all.map(([text]) => text), isOne ? KEEP_BOTH : KEEP_ALL], {
    ...{ do: 'amend', options: Object.fromEntries(all), fact, beside: beside.id, messageId },
    ...(over === undefined ? {} : { over }),
  });
}
const overOf = (thing: string, isOne: boolean): string => `${isOne ? 'Yes, ' : ''}${thing} is over`;
type Valued = Pick<Fact, 'predicate' | 'value'>;
const amountOf = (f: Valued): string | undefined => amountsIn(f.value)[0];
const isNewAmount = (row: Valued, now: Valued): boolean =>
  amountOf(row) !== undefined && amountOf(now) !== undefined && !isOtherThing(now, row);
/** Whether what is new takes the place of the first as it is, and is no bare amount that the first gets. */
export const isInstead = (row: Fact, fact: NewFact): boolean =>
  withAmount(row.value, fact.value) === null || isOtherThing(fact, row);
/**
 * One side of what the owner was asked, said once more: no second row of it. Of such a thing only a tap decides, so the
 * question comes to the talk in which they speak of it, unless it stands there already.
 */
function saidAgain(t: Tx, ledger: Ledger, g: Group, d: Which, m: Said): Fact | null {
  const says = (f: Fact): boolean =>
    (!isOtherThing(d.statement, f) || isNameIn(f, d.statement)) &&
    (ledger.same(t, f.value, d.statement.value) ||
      ledger.same(t, f.value, withAmount(f.value, d.value) ?? ''));
  for (const q of unanswered(t, d.refs)) {
    const beside = q.pending.do === 'amend' ? ledger.read(t, q.pending.beside) : null;
    if (beside === null) continue;
    const said = [beside, ...q.rows].find(says);
    if (said === undefined) continue;
    if (q.askedAt >= m.at || (q.isOpen && q.threadId === g.threadId)) return said;
    if (q.isOpen) t.updateCard(q.cardId, { state: 'superseded' });
    ledger.audit(t, { op: 'answered', target: q.cardId, origin: 'system' });
    const fact = { ...factOf(t, ledger, g, d.statement, m), value: d.value };
    const rows = said === beside ? q.rows : [beside];
    isChangeOf(t, ledger, g, { fact, rows, beside: said, messageId: m.id });
    return said;
  }
  return null;
}
/** What a card can offer: what is still in force and was not said after these words. */
const standing = (t: Tx, ledger: Ledger, refs: readonly string[], m: Said): Fact[] =>
  refs
    .flatMap((id) => ledger.read(t, id) ?? [])
    .filter((f) => f.validTo === null && ledger.saidAt(t, f) <= m.at)
    .slice(0, 6);
function whichIsOver(t: Tx, ledger: Ledger, g: Group, refs: readonly string[], m: Said): Result | null {
  const rows = standing(t, ledger, refs, m);
  if (rows.length === 0) return null;
  const isOne = rows.length === 1;
  const named = thingsOf(rows, g.bot).map((x): [string, string[]] => [overOf(x.thing, isOne), [x.row.id]]);
  const all: [string, string[]][] = rows.length > 1 ? [[ALL_OF_THEM, rows.map((f) => f.id)]] : [];
  const options = Object.fromEntries([...named, ...all]);
  const [name = ''] = Object.keys(choicesOf(rows, g.bot));
  const prompt = isOne ? `Is this over: "${name}"?` : 'Which of these is over?';
  const no = isOne ? STILL_SO : NONE_IS_OVER;
  const id = question(t, ledger, g, prompt, [...Object.keys(options), no], {
    ...{ do: 'over', options, messageId: m.id },
  });
  return { messageId: m.id, id, status: 'asked' };
}
const ALL_OF_THEM = 'All of them are over';
const NONE_IS_OVER = 'None of them is over';
const STILL_SO = 'No, it still holds';
const KEEP_BOTH = 'Keep both';
const KEEP_ALL = 'Keep all of them';
export const NONE_OF_THEM = 'None of them';

/** The yes on a card of an earlier version, which asked before a new value took the place of an old one. */
export const REPLACE = 'Replace';
/** The kind of all questions of this part. */
export const MEMORY = 'memory';
/** What a question is about: the rows that it may change, and to what. */
function about(p: Pending): unknown[] {
  if (p.do === 'replace') return [p.do, p.fact.instead ?? '', p.fact.value];
  if (p.do === 'sheet') return [p.do, p.ref];
  const ids = [...new Set(Object.values(p.options).flat())].sort();
  if (p.do === 'amend') return [p.do, ids, p.fact.value];
  return [p.do, ids, ...(p.do === 'audience' ? [p.to] : [])];
}
/** A card whose answer goes on with what waits. */
export function question(
  t: Tx,
  ledger: Ledger,
  g: Pick<Group, 'threadId' | 'labels'>,
  prompt: string,
  options: string[],
  pending: Pending,
): string {
  const asks = JSON.stringify([g.threadId, about(pending)]);
  const older = t
    .prepare(
      `SELECT c.id FROM cards c JOIN cursors x ON x.stream = 'card:' || c.id AND x.account_id = 'question:${MEMORY}'
       WHERE c.state = 'open' AND x.position ->> '$.asks' = ?`,
    )
    .all([sha256Hex(asks)]);
  const id = putQuestion(t, { kind: MEMORY, asks, threadId: g.threadId, labels: g.labels, prompt, options });
  // The new card asks it now, so nobody waits for a word on the older one.
  for (const c of older) ledger.audit(t, { op: 'answered', target: String(c['id']), origin: 'system' });
  ledger.audit(t, { op: 'asked', target: id, after: JSON.stringify(pending), origin: 'owner' });
  return id;
}
