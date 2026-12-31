import type { Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import { putNotice } from '../../engine/health.ts';
import { putQuestion } from '../../gateway/asked.ts';
import type { Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { withIsoDays } from '../dates.ts';
import { thingsOf } from './pointed.ts';
import { ENDED_BY_ANSWER, type Ledger, NONE_VALUE } from '../ledger.ts';
import { holds, plain } from '../tombstones.ts';
import type { Audience, Fact, Key, NewFact } from '../types.ts';
import type { Decision, Statement } from './decide.ts';
import type { Act } from './care-rows.ts';
import { doseOf, inWords, isOfCare, isRowOf, nameIn } from './care.ts';
import { isCared, isOneSubject } from './matter.ts';
import type { Place } from './phrases.ts';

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
  /**
   * What was said of a medicine, an allergy or an illness, and could not be told for certain: what each option does.
   * `beside`: the row with the owner's sentence, until they have said.
   */
  | {
      do: 'care';
      options: Record<string, Act[]>;
      choices?: Record<string, Act>;
      refs?: string[];
      separate?: boolean;
      beside: string;
      messageId: string;
    }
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
 * more or fewer bots, is not of this part, and nor are medicines, allergies and illnesses (`care-rows.ts`).
 */
export function apply(
  t: Tx,
  ledger: Ledger,
  g: Group,
  decisions: readonly Decision[],
): { results: Result[]; dropped: number; placed: Placed[] } {
  const results: Result[] = [];
  const placed: Placed[] = [];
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
      if (!isRefused(e)) throw e;
      dropped++;
    }
  };
  for (const d of decisions) if (d.do === 'keep') write(d, () => keep(t, ledger, g, d, sourceOf(d, d.quote)));
  return { results, dropped, placed };
}
const KEPT: ReadonlySet<Result['status']> = new Set(['saved', 'known', 'closed']);
/** The ledger does not take it: a secret, or something that was forgotten or has changed. */
export const isRefused = (e: unknown): boolean =>
  e instanceof XinuError && ['invalid_argument', 'conflict', 'not_found'].includes(e.code);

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
/** An end or a change about health is told in one line under the talk, with an undo. */
export function settled(
  t: Tx,
  ledger: Ledger,
  g: Pick<Group, 'threadId' | 'bot'>,
  row: Fact,
  by: string,
): void {
  const now = ledger.read(t, by);
  if (!isCared(row.predicate) || now === null || now.id === row.id || g.threadId === '') return;
  const card = putNotice(t, {
    ...{ code: SETTLED, threadId: g.threadId, actions: ['undo', 'ack'], labels: row.labels },
    text: lineOfHealth([row, ...besides(t, ledger, g, row, now)], now, g.bot),
  });
  const after = JSON.stringify({ was: row.id, now: now.id });
  ledger.audit(t, { op: 'settled', target: card ?? '', after, origin: 'system' });
}
/** Other doses of the same medicine: then the line says which one it is about. */
const besides = (t: Tx, ledger: Ledger, g: Pick<Group, 'threadId' | 'bot'>, row: Fact, now: Fact): Fact[] =>
  !isOfCare(row.predicate) || row.space === null
    ? []
    : ledger
        .ofKind(t, { ...g, space: row.space }, row.predicate.split('/')[0] ?? '')
        .filter(
          (f) => f.id !== now.id && isOneSubject(f.subject, row.subject) && isRowOf({ name: nameIn(row) }, f),
        );
function lineOfHealth(rows: readonly [Fact, ...Fact[]], now: Fact, bot: string): string {
  const [row] = rows;
  const [{ thing, isKnown } = { thing: '', isKnown: false }] = thingsOf(rows, bot);
  const name = `${thing[0]?.toUpperCase() ?? ''}${thing.slice(1)}`;
  if (now.value === NONE_VALUE || (isKnown && !isOfCare(row.predicate))) return `${name} is over.`;
  if (!isKnown) return `Changed: ${thing}.`;
  const [was, is] = [row, now].map((f) => inWords(doseOf(f)));
  return `${name}: ${was === '' ? '' : `${was ?? ''} before, `}${is ?? ''} now.`;
}
export const SETTLED = 'memory_settled';
/** The undo of that line: all is as it was, and what took the place of the row was never so. */
export function unsettle(t: Tx, ledger: Ledger, cardId: string): void {
  const row = t.prepare("SELECT after FROM memory_audit WHERE op = 'settled' AND target = ?").get([cardId]);
  if (row === undefined) throw new XinuError('not_found', 'this card takes nothing back');
  const { was, now } = JSON.parse(String(row['after'])) as { was: string; now: string };
  ledger.takeBack(t, was, now);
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
export function keep(t: Tx, ledger: Ledger, g: Group, s: Statement, m: Said): Result | null {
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
    settled(t, ledger, g, f, end);
  }
  const isClosed = s.isEnd === true && over.length > 0;
  const status = { applied: 'saved', duplicate: 'known', queued: 'waiting' } as const;
  return { messageId: m.id, id: kept.id, status: isClosed ? 'closed' : status[kept.status] };
}

export function factOf(t: Tx, ledger: Ledger, g: Group, s: Statement, m: Said): NewFact {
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

export const NONE_OF_THEM = 'None of them';

/** The yes on a card of an earlier version, which asked before a new value took the place of an old one. */
export const REPLACE = 'Replace';
/** The kind of all questions of this part. */
export const MEMORY = 'memory';
/** What a question is about: the rows that it may change, and to what. */
function about(p: Pending): unknown[] {
  if (p.do === 'replace') return [p.do, p.fact.instead ?? '', p.fact.value];
  if (p.do === 'sheet') return [p.do, p.ref];
  if (p.do === 'care') return [p.do, p.beside, Object.keys(p.options)];
  const ids = [...new Set(Object.values(p.options).flat())].sort();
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
