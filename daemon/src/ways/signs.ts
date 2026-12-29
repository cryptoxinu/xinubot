import type { JsonObject, QuestionCard } from '@xinu/proto';
import { type EventTime, localIn, utcOf } from '../connectors/calendar/time.ts';
import type { EventChanges } from '../connectors/calendar/index.ts';
import type { Reader } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { HIDDEN, saysForgotten } from '../memory/tombstones.ts';
import { answerSigns } from './answers.ts';
import { DOES, suggests } from './words.ts';
import { type Key, type Sign, type WayArea, LEARNS_FOR, areaOf } from './types.ts';

/** So many of the newest acts of a kind are read, and of the acts of one tool. More of them say nothing else. */
const MOST = 600;
const HOUR = 3_600_000;
const MINUTE = 60_000;
const THEIRS = `(SELECT id FROM devices WHERE ${IN_HAND})`;
/** A chat that is private to a device teaches nothing (R-695, point 1). */
const OPEN = 'h.private_to IS NULL';

export interface Look {
  r: Reader;
  space: string;
  now: number;
  zone: string;
  /** The person behind an address or an id, as they are called now. Null: nobody of the address book. */
  personOf: (handleOrId: string) => string | null;
}
/** What is asked for. `tools`: of a run, whose words are about these. Without it all is read, for the page. */
export interface Wanted {
  areas: readonly WayArea[];
  tools?: readonly string[];
}
type Take = (l: Look, since: number, wanted: Wanted) => Sign[];

const parsed = <T>(v: unknown): T | null => (typeof v === 'string' ? (JSON.parse(v) as T) : null);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

type Timed = Extract<EventTime, { kind: 'timed' }>;
interface Aimed {
  act?: string;
  after?: EventChanges | null;
  before?: EventChanges | null;
  response?: string;
  attendees?: string[];
}
/** A time on the clock of the owner. Most are written on it already, and to turn hundreds of others takes its time. */
const onTheirClock = (t: Timed, zone: string): string =>
  t.timeZone === zone ? t.at : localIn(utcOf(t, zone), zone);
const wallMs = (local: string): number => Date.parse(`${local}Z`);
const lengthOf = (start: Timed, end: Timed, zone: string): number =>
  start.timeZone === end.timeZone ? wallMs(end.at) - wallMs(start.at) : utcOf(end, zone) - utcOf(start, zone);

/** What a yes or a no to a change of the calendar says of times, days, lengths and people. */
function eventSigns(l: Look, target: Aimed, isYes: boolean, by: Pick<Sign, 'at' | 'ref'>): Sign[] {
  const { act, after, before, response, attendees = [] } = target;
  const answers = act === 'respond';
  const accepts = response === 'accepted' || response === 'tentative';
  if (answers && response === undefined) return [];
  if (!answers && act !== 'create' && act !== 'update') return [];
  // To let a bot decline is a no to the time, and to stop it from declining says nothing of it.
  if (answers && !accepts && !isYes) return [];
  const takes = answers ? isYes && accepts : isYes;
  const side = takes ? 'yes' : 'no';
  const { start, end } = { ...before, ...after };
  const signs: Sign[] = [];
  const add = (key: Key, s = side, n?: number): void =>
    void signs.push({ key, side: s, ...by, ...(n === undefined ? {} : { n }) });
  if (start?.kind === 'timed' && (act !== 'update' || after?.start !== undefined)) {
    const at = onTheirClock(start, l.zone);
    const [h = 0, m = 0] = at.slice(11).split(':').map(Number);
    add({ name: 'start' }, side, h * 60 + m);
    add({ name: 'end' }, side, h * 60 + m);
    add({ name: 'day', part: String(new Date(wallMs(at)).getUTCDay() || 7) });
    const long = end?.kind === 'timed' ? Math.round(lengthOf(start, end, l.zone) / MINUTE) : 0;
    // An invitation is as long as somebody else made it.
    if (isYes && !answers && long > 0 && long <= 8 * 60) add({ name: 'length' }, String(long));
  }
  const people = new Set(attendees.flatMap((h) => l.personOf(h) ?? []));
  if (people.size <= 3 && act !== 'update') for (const person of people) add({ name: 'meets', person });
  return signs;
}

const toolsIn = (l: Look): string[] =>
  l.r
    .prepare('SELECT DISTINCT tool FROM actions WHERE space = ?')
    .all([l.space])
    .map((a) => String(a['tool']));
/** Cards that they signed or declined, what they ordered in their own words, and what they undid. */
const acts: Take = (l, since, { areas, tools }) =>
  (tools === undefined
    ? toolsIn(l)
    : [...new Set([...(areas.includes('scheduling') ? ['calendar'] : []), ...tools])]
  ).flatMap((tool) => actsWith(l, tool, since));
function actsWith(l: Look, tool: string, since: number): Sign[] {
  const rows = l.r
    .prepare(
      `SELECT act.id, act.operation, act.target, act.offer, h.id AS thread, p.decision,
         coalesce(p.created_at, act.created_at) AS at, act.facts ->> '$.order' AS ordered,
         (SELECT max(w.created_at) FROM cards c JOIN way_presses w ON w.ref = c.id AND w.kind = 'undo'
            WHERE c.action_id = act.id AND w.device_id IN ${THEIRS}) AS undone
       FROM (SELECT id, run_id, operation, target, offer, facts, created_at FROM actions
           WHERE space = ?1 AND tool = ?2 AND created_at >= ?3 ORDER BY created_at DESC LIMIT ${MOST}) act
         JOIN runs x ON x.id = act.run_id JOIN threads h ON h.id = x.thread_id
         LEFT JOIN approvals p ON p.id = (SELECT q.id FROM approvals q WHERE q.action_id = act.id
           AND q.device_id IN ${THEIRS} ORDER BY q.created_at DESC LIMIT 1)
       WHERE ${OPEN} AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.action_id = act.id)
         AND (p.id IS NOT NULL OR ordered IS NOT NULL OR undone IS NOT NULL)`,
    )
    .all([l.space, tool, since]);
  return rows.flatMap((row): Sign[] => {
    const target = parsed<JsonObject>(row['target']) ?? {};
    if ('purged' in target) return [];
    const { decision } = row;
    const undone = typeof row['undone'] === 'number';
    const isYes = !undone && decision !== 'deny';
    const by = {
      ...{ at: undone ? Number(row['undone']) : Number(row['at']), ref: String(row['id']) },
      threadId: String(row['thread']),
    };
    const what = `${tool}.${text(row['operation'])}`;
    // What they ordered themselves is no answer to something that a bot wanted.
    const isAnswer = decision !== null || (undone && row['ordered'] === null);
    const { choices = [] } = parsed<{ choices?: string[] }>(row['offer']) ?? {};
    return [
      ...(tool === 'calendar' ? eventSigns(l, target, isYes, by) : []),
      ...(DOES[what] === undefined || !isAnswer
        ? []
        : [{ key: { name: 'do' as const, part: what }, side: isYes ? 'yes' : 'no', ...by }]),
      ...(choices.includes('always') && (decision === 'once' || decision === 'always')
        ? [{ key: { name: 'each' as const }, side: decision === 'once' ? 'yes' : 'no', ...by }]
        : []),
    ];
  });
}

const answers: Take = (l, since) => {
  const isForgotten = saysForgotten(l.r, l.space);
  return l.r
    .prepare(
      `SELECT c.id, c.body, c.resolved_at, h.id AS thread FROM cards c JOIN threads h ON h.id = c.thread_id
       WHERE c.kind = 'question' AND c.created_at >= ?2 AND h.space = ?1 AND ${OPEN} AND c.created_by = 'bot'
         AND c.state = 'resolved' AND c.resolved_by IN ${THEIRS} AND c.id NOT IN (${HIDDEN})
       ORDER BY c.created_at DESC LIMIT ${MOST}`,
    )
    .all([l.space, since])
    .flatMap((c) => {
      const body = parsed<QuestionCard>(c['body']);
      if (body === null || typeof body.prompt !== 'string') return [];
      const by = { at: Number(c['resolved_at']), ref: String(c['id']), threadId: String(c['thread']) };
      const signs = answerSigns(body, by);
      return signs.length > 0 && isForgotten(`${body.prompt}\n${body.answer ?? ''}`) ? [] : signs;
    });
};

export const bucketOf = (tookMs: number): string =>
  tookMs <= HOUR ? 'hour' : tookMs <= 24 * HOUR ? 'day' : 'later';

/** Whom they answer, and how soon. One that they threw away was turned down. One that lapsed was perhaps never seen. */
const drafts: Take = (l, since) =>
  l.r
    .prepare(
      `SELECT d.id, d.state, d.created_at, d.newest_message_id, d.context ->> '$.recipients' AS recipients,
         h.id AS thread, c.resolved_at,
         c.resolved_by IN ${THEIRS} AS by_them,
         (SELECT max(p.created_at) FROM approvals p WHERE p.action_id = d.action_id AND p.decision <> 'deny'
            AND p.device_id IN ${THEIRS}) AS signed
       FROM drafts d JOIN threads h ON h.id = d.thread_id JOIN cards c ON c.id = d.card_id
       WHERE d.space = ?1 AND ${OPEN} AND d.created_at >= ?2 AND d.state IN ('sent', 'discarded')
       ORDER BY d.created_at DESC LIMIT ${MOST}`,
    )
    .all([l.space, since])
    .flatMap((d): Sign[] => {
      const recipients = parsed<{ handle: string }[]>(d['recipients']) ?? [];
      const [one, ...more] = recipients;
      const person = one === undefined || more.length > 0 ? null : l.personOf(one.handle);
      if (person === null) return [];
      const signed = typeof d['signed'] === 'number' ? d['signed'] : null;
      const isSent = d['state'] === 'sent';
      // Sent under a standing order is no act of theirs.
      if (isSent && signed === null && d['by_them'] !== 1) return [];
      if (d['state'] === 'discarded' && d['by_them'] !== 1) return [];
      const [made, over] = [Number(d['created_at']), Number(d['resolved_at'] ?? d['created_at'])];
      const by = { at: signed ?? over, ref: String(d['id']), threadId: String(d['thread']) };
      const isReply = typeof d['newest_message_id'] === 'string';
      return [
        ...(isReply ? [{ key: { name: 'left' as const, person }, side: isSent ? 'yes' : 'no', ...by }] : []),
        ...(isReply && isSent
          ? [{ key: { name: 'speed' as const, person }, side: bucketOf(by.at - made), ...by }]
          : []),
      ];
    });

/** Whether they make our texts shorter or longer. How they write is what the voices learn (L13). */
const edits: Take = (l, since) =>
  l.r
    .prepare(
      `SELECT e.id, e.kind, e.created_at, e.recipients, a.size AS was, b.size AS now, h.id AS thread FROM style_events e
         JOIN drafts d ON d.id = e.draft_id JOIN threads h ON h.id = d.thread_id JOIN blobs a ON a.sha256 = e.draft_blob
         LEFT JOIN blobs b ON b.sha256 = e.final_blob
       WHERE e.space = ?1 AND ${OPEN} AND e.created_at >= ?2 AND e.kind <> 'discarded' AND e.origin = 'owner'
       ORDER BY e.created_at DESC LIMIT ${MOST}`,
    )
    .all([l.space, since])
    .flatMap((e): Sign[] => {
      const share = typeof e['now'] === 'number' && Number(e['was']) > 0 ? e['now'] / Number(e['was']) : 1;
      const side = share <= 0.8 ? 'shorter' : share >= 1.25 ? 'longer' : 'same';
      const by = { at: Number(e['created_at']), ref: String(e['id']), threadId: String(e['thread']) };
      const to = parsed<string[]>(e['recipients']) ?? [];
      const person = to.length === 1 ? l.personOf(to[0] ?? '') : null;
      return [
        { key: { name: 'words' }, side, ...by },
        ...(person === null ? [] : [{ key: { name: 'words' as const, person }, side, ...by }]),
      ];
    });

const suggestions: Take = (l, since) =>
  l.r
    .prepare(
      `SELECT p.id, p.kind, p.state, c.resolved_at, h.id AS thread FROM cards c JOIN threads h ON h.id = c.thread_id
         JOIN proposals p ON p.id = c.body ->> '$.proposalId'
       WHERE c.kind = 'proposal' AND c.created_at >= ?2 AND h.space = ?1 AND ${OPEN} AND c.resolved_at IS NOT NULL
         AND p.state IN ('accepted', 'rejected') AND p.decided_by IN ${THEIRS}
       ORDER BY c.created_at DESC LIMIT ${MOST}`,
    )
    .all([l.space, since])
    .flatMap((p): Sign[] => {
      const kind = String(p['kind']);
      if (suggests(kind) === null) return [];
      const by = { at: Number(p['resolved_at']), ref: String(p['id']), threadId: String(p['thread']) };
      return [
        { key: { name: 'suggest', part: kind }, side: p['state'] === 'accepted' ? 'yes' : 'no', ...by },
      ];
    });

/** Runs at a computer: those that they took over, and beside them the ones that they left to the bot. */
const takeovers: Take = (l, since) => {
  const rows = l.r
    .prepare(
      `SELECT x.id, h.id AS thread, x.created_at, (SELECT w.created_at FROM way_presses w WHERE w.ref = x.id
           AND w.kind = 'takeover' AND w.device_id IN ${THEIRS}) AS taken
       FROM runs x JOIN threads h ON h.id = x.thread_id WHERE x.space = ?1 AND ${OPEN} AND x.id IN (
         SELECT ref FROM way_presses WHERE kind = 'takeover' AND created_at >= ?2
         UNION SELECT run_id FROM actions WHERE space = ?1 AND tool = 'browser' AND created_at >= ?2)
       ORDER BY x.created_at DESC LIMIT ${MOST}`,
    )
    .all([l.space, since]);
  // Without one of theirs there is nothing that the others could stand against.
  if (!rows.some((x) => typeof x['taken'] === 'number')) return [];
  return rows.map((x) => ({
    ...{ key: { name: 'takes' as const }, side: typeof x['taken'] === 'number' ? 'yes' : 'no' },
    ...{ at: Number(x['taken'] ?? x['created_at']), ref: String(x['id']), threadId: String(x['thread']) },
  }));
};

/** Mails from before, looked at once when the owner asked for it. Of an account that is gone they count no more. */
const past: Take = (l, since) =>
  l.r
    .prepare(
      `SELECT p.ref, p.entity_id, p.took_ms, p.created_at FROM way_past p JOIN accounts a ON a.id = p.account_id
       WHERE p.space = ?1 AND a.space = ?1 AND a.state <> 'removing' AND p.created_at >= ?2
       ORDER BY p.created_at DESC LIMIT ${MOST}`,
    )
    .all([l.space, since])
    .flatMap((p): Sign[] => {
      const person = l.personOf(String(p['entity_id']));
      if (person === null) return [];
      const by = { at: Number(p['created_at']), ref: String(p['ref']) };
      const took = p['took_ms'];
      return [
        { key: { name: 'left', person }, side: typeof took === 'number' ? 'yes' : 'no', ...by },
        ...(typeof took === 'number'
          ? [{ key: { name: 'speed' as const, person }, side: bucketOf(took), ...by }]
          : []),
      ];
    });

const FROM: readonly { take: Take; areas: readonly WayArea[] }[] = [
  { take: acts, areas: ['scheduling', 'asking'] },
  { take: answers, areas: ['scheduling', 'spending'] },
  { take: drafts, areas: ['priorities'] },
  { take: edits, areas: ['tone'] },
  { take: suggestions, areas: ['asking'] },
  { take: takeovers, areas: ['asking'] },
  { take: past, areas: ['priorities'] },
];

/**
 * What the owner's own acts of the last half year say, read from the rows that hold them (R-695). Nothing of it is written
 * down, so what is purged or taken back with a device is gone from here in the same moment. `from`: when they had all of
 * it removed. A look at past mail that they ask for after that counts whole.
 */
export function signsOf(l: Look, wanted: Wanted, from: number): Sign[] {
  const since = l.now - LEARNS_FOR;
  const { areas, tools } = wanted;
  return FROM.filter((f) => f.areas.some((a) => areas.includes(a)))
    .filter((f) => tools === undefined || f.take === acts || f.areas.some((a) => a !== 'asking'))
    .flatMap((f) => {
      const signs = f.take(l, since, wanted);
      return f.take === past ? signs : signs.filter((s) => s.at > from);
    })
    .filter((s) => areas.includes(areaOf(s.key)));
}
