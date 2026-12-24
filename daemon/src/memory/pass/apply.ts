import type { Labels } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { withIsoDays } from '../dates.ts';
import { choicesOf } from './pointed.ts';
import { type Ledger, NONE_VALUE } from '../ledger.ts';
import { spoken } from '../predicates.ts';
import { holds, plain } from '../tombstones.ts';
import type { Audience, Fact, Key, NewFact } from '../types.ts';
import { type Decision, SAID, type Statement } from './decide.ts';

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
  /** A new amount, of one of these or of something new. */
  | { do: 'amend'; options: Record<string, string>; fact: NewFact; messageId: string }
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

  for (const d of decisions) {
    if (d.do === 'teach' || d.do === 'forget' || d.do === 'audience') continue;
    try {
      const m = sourceOf(d.do === 'which' ? d.statement.quote : d.quote);
      const r = t.savepoint((): Result | null =>
        d.do === 'close'
          ? close(t, ledger, g, d, m)
          : d.do === 'which'
            ? which(t, ledger, g, d, m)
            : keep(t, ledger, g, d, m),
      );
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
  const row = ledger.read(t, d.ref);
  // What was said after it stands.
  if (row === null || row.validTo !== null || ledger.saidAt(t, row) > m.at) return null;
  const closed = { messageId: m.id, id: row.id, status: 'closed' as const };
  if (d.kept) {
    ledger.close(t, row.id, 'owner');
    return closed;
  }
  const fact: NewFact = {
    ...{ ...sameKey(row), kind: 'fact', space: row.space, value: NONE_VALUE, validFrom: m.at },
    ...{ origin: 'owner', labels: NONE, sensitive: row.sensitive, knownTo: row.knownTo, knownBy: 'rule' },
    ...{ unsure: false, source: m.id, runId: m.runId },
  };
  if (g.labels.untrusted && row.origin === 'owner') return doubted(t, ledger, g, row, fact, m);
  ledger.write(t, fact);
  return closed;
}
const sameKey = ({ scope, subject, predicate }: Key): Key => ({ scope, subject, predicate });

function keep(t: Tx, ledger: Ledger, g: Group, s: Statement, m: Said): Result | null {
  const there = ledger.inForce(t, s);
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
    return doubted(t, ledger, g, there, fact, m);
  const kept = ledger.write(t, fact);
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
    ...(s.past ? { validTo: Math.max(since, until) } : {}),
    ...(s.byBot
      ? { origin: 'agent' as const, labels: g.labels, source: g.previousId ?? m.id, direct: true as const }
      : { origin: 'owner' as const, labels: NONE, source: m.id }),
  };
}

/** "It is 10 mg now", and there are two things that it can be of: a wrong dose is worse than one question. */
function which(
  t: Tx,
  ledger: Ledger,
  g: Group,
  d: Extract<Decision, { do: 'which' }>,
  m: Said,
): Result | null {
  const rows = d.refs.flatMap((id) => ledger.read(t, id) ?? []).filter((f) => ledger.saidAt(t, f) <= m.at);
  if (rows.length === 0) return null;
  const options = choicesOf(rows.slice(0, 6), g.bot);
  const fact = factOf(t, ledger, g, d.statement, m);
  const id = question(t, ledger, g, `What is ${fact.value} now?`, [...Object.keys(options), SOMETHING_NEW], {
    ...{ do: 'amend', options, fact, messageId: m.id },
  });
  return { messageId: m.id, id, status: 'asked' };
}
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
