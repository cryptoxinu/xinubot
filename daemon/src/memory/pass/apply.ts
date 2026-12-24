import type { Labels } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { withIsoDays } from '../dates.ts';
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
  | { do: 'forget'; options: Record<string, string>; messageId: string };

/**
 * Writes what was decided, in the caller's transaction. A secret, a forgotten thing of the bot and a guess that would
 * replace what is known are passed over; nothing of that is an error to the owner.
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
  const today = ledger.today(t);
  const sourceOf = (words: string): Said =>
    g.messages.find((m) => holds(plain(withIsoDays(m.words, today)), plain(withIsoDays(words, today)))) ??
    last;

  for (const d of decisions) {
    if (d.do === 'teach') continue;
    try {
      const r = t.savepoint((): Result | null =>
        d.do === 'close' ? close(t, ledger, g, d, last) : keep(t, ledger, g, d, sourceOf(d.value)),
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
  if (row === null || row.validTo !== null) return null;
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
  const other = there !== null && !ledger.isHidden(t, there.id) && !ledger.same(t, there.value, s.value);
  if (s.unsure && other && !s.past) return null;
  // One row for each thing: what code kept of this message as it stood says it already.
  const asSaid = ledger
    .fromMessage(t, m.id)
    .some((f) => f.predicate.startsWith(`${SAID}/`) && holds(plain(f.value), plain(s.value)));
  if (asSaid && !s.predicate.startsWith(`${SAID}/`)) return null;
  const fact: NewFact = {
    ...{ kind: s.kind, scope: s.scope, space: s.space, subject: s.subject, predicate: s.predicate },
    ...{ value: s.value, validFrom: m.at, sensitive: s.sensitive, unsure: s.unsure },
    ...(m.runId === '' ? {} : { runId: m.runId }),
    ...{ knownTo: s.knownTo, knownBy: s.knownBy },
    ...(s.reason === undefined ? {} : { reason: s.reason }),
    ...(s.due === undefined ? {} : { due: s.due }),
    ...(s.past ? { validTo: m.at } : {}),
    ...(s.byBot
      ? { origin: 'agent' as const, labels: g.labels, source: g.previousId ?? m.id, direct: true as const }
      : { origin: 'owner' as const, labels: NONE, source: m.id }),
  };
  if (s.byBot && (g.labels.untrusted || g.previousId === null)) return null;
  if (g.labels.untrusted && other && there.origin === 'owner' && !s.past && !s.byBot)
    return doubted(t, ledger, g, there, fact, m);
  const kept = ledger.write(t, fact);
  const status = { applied: 'saved', duplicate: 'known', queued: 'waiting' } as const;
  return { messageId: m.id, id: kept.id, status: status[kept.status] };
}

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
