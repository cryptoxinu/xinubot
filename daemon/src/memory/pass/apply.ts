import type { Labels } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { putNotice } from '../../engine/health.ts';
import type { Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { withIsoDays } from '../dates.ts';
import { choicesOf } from './pointed.ts';
import { type Ledger, NONE_VALUE } from '../ledger.ts';
import { secondOf, spoken, withAmount } from '../predicates.ts';
import { holds, plain } from '../tombstones.ts';
import type { Audience, Fact, Key, NewFact } from '../types.ts';
import { type Decision, SAID, type Statement } from './decide.ts';
import { isDebt, isMoney, isOtherThing } from './matter.ts';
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

/** What waits for one word of the owner. The options of its card are the keys. */
export type Pending =
  | { do: 'replace'; fact: NewFact; messageId: string }
  | { do: 'audience'; options: Record<string, string>; to: Audience; messageId: string }
  | { do: 'forget'; options: Record<string, string>; messageId: string }
  /** Which of these is over. */
  | { do: 'over'; options: Record<string, string[]>; messageId: string }
  /** A new value, of one of these or of something new. `beside`: the row that holds it until the owner has said. */
  | { do: 'amend'; options: Record<string, string>; fact: NewFact; beside?: string; messageId: string }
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
): { results: Result[]; dropped: number } {
  const results: Result[] = [];
  const asked = new Set<string>();
  let dropped = 0;
  const last = g.messages.at(-1);
  if (last === undefined) return { results, dropped };
  // Each message by its own day: "tomorrow" is another one a day later.
  const dated = g.messages.map((m) => {
    const day = ledger.dayOf(t, m.at);
    return { m, day, words: plain(withIsoDays(m.words, day)) };
  });
  const sourceOf = (quote: string): Said =>
    dated.find((d) => holds(d.words, plain(withIsoDays(quote, d.day))))?.m ?? last;

  for (const given of decisions) {
    if (given.do === 'teach' || given.do === 'forget' || given.do === 'audience') continue;
    const m = sourceOf(given.do === 'which' ? given.statement.quote : given.quote);
    // One card for a message, whatever it leaves open, and none where there is no talk to put it in.
    const isAsked = asked.has(m.id) || g.threadId === '';
    try {
      const r = t.savepoint((): Result | null =>
        given.do === 'close'
          ? close(t, ledger, g, given, m)
          : given.do === 'over'
            ? isAsked
              ? null
              : whichIsOver(t, ledger, g, given.refs, m)
            : given.do === 'which' && !isAsked
              ? which(t, ledger, g, given, m)
              : keep(t, ledger, g, given.do === 'which' ? given.statement : given, m),
      );
      if (given.do === 'which' || given.do === 'over') asked.add(m.id);
      if (r === null) dropped++;
      else results.push(r);
    } catch (e) {
      if (!(e instanceof XinuError) || !['invalid_argument', 'conflict', 'not_found'].includes(e.code))
        throw e;
      dropped++;
    }
  }
  return { results, dropped };
}

function close(
  t: Tx,
  ledger: Ledger,
  g: Group,
  d: Extract<Decision, { do: 'close' }>,
  m: Said,
): Result | null {
  const row = ledger.read(t, d.end.row.id);
  // What was said after it stands.
  if (row === null || row.validTo !== null || ledger.saidAt(t, row) > m.at) return null;
  const closed = { messageId: m.id, id: row.id, status: 'closed' as const };
  if (!d.kept && g.labels.untrusted && row.origin === 'owner')
    return doubted(t, ledger, g, row, isOver(row, m), m);
  settled(t, ledger, g, row, finish(t, ledger, row, m));
  return closed;
}
/** A promise stays findable, and anything else is followed by a row that says it is over. */
export function finish(t: Tx, ledger: Ledger, row: Fact, m: Pick<Said, 'id' | 'runId' | 'at'>): string {
  if (row.kind !== 'promise') return ledger.write(t, isOver(row, m)).id;
  ledger.close(t, row.id, 'owner');
  return row.id;
}
/** An end about money is told in one line under the talk, with an undo, and asks nothing. */
function settled(t: Tx, ledger: Ledger, g: Group, row: Fact, by: string): void {
  const now = ledger.read(t, by);
  if (!isMoney(row.predicate) || now === null || now.id === row.id || g.threadId === '') return;
  const [who] = row.subject === 'owner' ? [secondOf(row.predicate).replaceAll('_', ' ')] : [row.subject];
  const name = who === '' ? spoken(row.predicate) : who;
  const what = `${name[0]?.toUpperCase() ?? ''}${name.slice(1)}${isDebt(row.predicate) && who !== '' ? "'s" : ':'} ${row.value}`;
  const card = putNotice(t, {
    ...{ code: SETTLED, threadId: g.threadId, actions: ['undo', 'ack'], labels: row.labels },
    text: now.value === NONE_VALUE ? `${what}: settled.` : `${what} is now ${now.value}.`,
  });
  const after = JSON.stringify({ was: row.id, now: now.id });
  ledger.audit(t, { op: 'settled', target: card ?? '', after, origin: 'system' });
}
export const SETTLED = 'memory_settled';
/** The undo of that line: the row holds again as it was. */
export function unsettle(t: Tx, ledger: Ledger, cardId: string): void {
  const row = t.prepare("SELECT after FROM memory_audit WHERE op = 'settled' AND target = ?").get([cardId]);
  if (row === undefined) throw new XinuError('not_found', 'this card takes nothing back');
  const { was, now } = JSON.parse(String(row['after'])) as { was: string; now: string };
  ledger.restore(t, was, now);
}
const isOver = (row: Fact, m: Pick<Said, 'id' | 'runId' | 'at'>): NewFact => ({
  ...{ ...sameKey(row), kind: 'fact', space: row.space, value: NONE_VALUE, validFrom: m.at },
  ...{ origin: 'owner', labels: NONE, sensitive: row.sensitive, knownTo: row.knownTo, knownBy: 'rule' },
  ...{ unsure: false, source: m.id, instead: row.id },
  ...(m.runId === '' ? {} : { runId: m.runId }),
});
const sameKey = ({ scope, subject, predicate }: Key): Key => ({ scope, subject, predicate });

function keep(t: Tx, ledger: Ledger, g: Group, s: Statement, m: Said): Result | null {
  const ending = s.end === undefined ? null : ledger.read(t, s.end.row.id);
  const there = (ending?.validTo === null ? ending : null) ?? ledger.inForce(t, s);
  const other =
    there !== null &&
    !ledger.isHidden(t, there.id) &&
    !ledger.same(t, there.value, s.value) &&
    ledger.saidAt(t, there) <= m.at;
  if (s.unsure && other && !s.past) return null;
  // One row for each thing: what code kept of this message as it stood says it already.
  const asSaid = ledger
    .fromMessage(t, m.id)
    .some((f) => f.predicate.startsWith(`${SAID}/`) && holds(plain(f.value), plain(s.value)));
  if (asSaid && !s.predicate.startsWith(`${SAID}/`)) return null;
  const fact = factOf(t, ledger, g, s, m);
  if (s.byBot && (g.labels.untrusted || g.previousId === null)) return null;
  if (g.labels.untrusted && other && there.origin === 'owner' && !s.past && !s.byBot)
    return doubted(t, ledger, g, there, { ...fact, instead: there.id }, m);
  const kept = ledger.write(t, fact);
  if (kept.replaced !== undefined && kept.replaced === ending?.id) settled(t, ledger, g, ending, kept.id);
  const status = { applied: 'saved', duplicate: 'known', queued: 'waiting' } as const;
  return { messageId: m.id, id: kept.id, status: status[kept.status] };
}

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
    ...(s.end === undefined ? {} : { instead: s.end.row.id }),
    ...(s.past ? { validTo: Math.max(since, until) } : {}),
    ...(s.byBot
      ? { origin: 'agent' as const, labels: g.labels, source: g.previousId ?? m.id, direct: true as const }
      : { origin: 'owner' as const, labels: NONE, source: m.id }),
  };
}

type Which = Extract<Decision, { do: 'which' }>;
/** "It is 10 mg now", and nothing says of what: it is kept beside what is known, and the owner says what it changes. */
function which(t: Tx, ledger: Ledger, g: Group, d: Which, m: Said): Result | null {
  const said = saidAgain(t, ledger, g, d, m);
  if (said !== null) return { messageId: m.id, id: said.id, status: 'known' };
  const rows = standing(t, ledger, d.refs, m);
  const beside = keep(t, ledger, g, d.statement, m);
  if (rows.length === 0 || beside?.status !== 'saved') return beside;
  isChangeOf(t, ledger, g, { d, rows, beside: beside.id }, m);
  return beside;
}
function isChangeOf(
  t: Tx,
  ledger: Ledger,
  g: Group,
  { d, rows, beside }: { d: Which; rows: readonly Fact[]; beside: string },
  m: Said,
): void {
  const options = choicesOf(rows, g.bot);
  const fact = { ...factOf(t, ledger, g, d.statement, m), value: d.value };
  const [name] = Object.keys(options);
  const second = secondOf(d.statement.predicate).replaceAll('_', ' ');
  const what = second === '' ? d.statement.value : `${second}, ${d.value}`;
  const prompt =
    rows.length === 1
      ? `"${what}": is that instead of "${name ?? ''}"?`
      : `Is "${what}" a change of one of these?`;
  question(t, ledger, g, prompt, [...Object.keys(options), SOMETHING_NEW], {
    ...{ do: 'amend', options, fact, beside, messageId: m.id },
  });
}
/**
 * One side of what the owner was asked, said once more: no second row of it. Of such a thing only a tap decides, so the
 * question comes to the talk in which they speak of it, unless it stands there already.
 */
function saidAgain(t: Tx, ledger: Ledger, g: Group, d: Which, m: Said): Fact | null {
  const says = (f: Fact): boolean =>
    !isOtherThing(d.statement, f) &&
    (ledger.same(t, f.value, d.statement.value) ||
      ledger.same(t, f.value, withAmount(f.value, d.value) ?? ''));
  for (const q of unanswered(t, d.refs)) {
    const beside = q.pending.do === 'amend' ? ledger.read(t, q.pending.beside ?? '') : null;
    if (beside === null) continue;
    const said = [beside, ...q.rows].find(says);
    if (said === undefined) continue;
    if (q.askedAt >= m.at || (q.isOpen && q.threadId === g.threadId)) return said;
    if (q.isOpen) t.updateCard(q.cardId, { state: 'superseded' });
    ledger.audit(t, { op: 'answered', target: q.cardId, origin: 'system' });
    isChangeOf(t, ledger, g, { d, rows: said === beside ? q.rows : [beside], beside: said.id }, m);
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
  const named = Object.entries(choicesOf(rows, g.bot)).map(([name, id]): [string, string[]] => [name, [id]]);
  const all: [string, string[]][] = rows.length > 1 ? [[ALL_OF_THEM, rows.map((f) => f.id)]] : [];
  const options = Object.fromEntries([...named, ...all]);
  const prompt = named.length === 1 ? `Is this over: "${named[0]?.[0] ?? ''}"?` : 'Which of these is over?';
  const no = named.length === 1 ? STILL_SO : NONE_OF_THEM;
  const id = question(t, ledger, g, prompt, [...Object.keys(options), no], {
    ...{ do: 'over', options, messageId: m.id },
  });
  return { messageId: m.id, id, status: 'asked' };
}
const ALL_OF_THEM = 'All of them';
const STILL_SO = 'It still holds';
export const NONE_OF_THEM = 'None of them';
export const SOMETHING_NEW = 'Something new';

export const REPLACE = 'Replace';
const LEAVE = 'Leave it';
/** The one question that a statement of the owner can bring (R-305): outside text was read before they said it. */
function doubted(t: Tx, ledger: Ledger, g: Group, there: Fact, fact: NewFact, m: Said): Result {
  const what = `${there.subject === 'owner' ? 'your' : `${there.subject},`} ${spoken(there.predicate)}`;
  const prompt =
    fact.value === NONE_VALUE
      ? `I know of ${what}: "${there.value}". Is that no longer so?`
      : `I know of ${what}: "${there.value}". Replace it with "${fact.value}"?`;
  const id = question(t, ledger, g, prompt, [REPLACE, LEAVE], { do: 'replace', fact, messageId: m.id });
  return { messageId: m.id, id, status: 'asked' };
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
  const id = t.putCard({
    ...{ kind: 'question', threadId: g.threadId, createdBy: 'engine', labels: g.labels },
    body: { prompt, options, allowFreeText: false },
  });
  ledger.audit(t, { op: 'asked', target: id, after: JSON.stringify(pending), origin: 'owner' });
  return id;
}
