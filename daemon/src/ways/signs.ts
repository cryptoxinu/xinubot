import type { JsonObject, QuestionCard } from '@xinu/proto';
import { dayIn, localIn, utcOf } from '../connectors/calendar/time.ts';
import type { EventChanges } from '../connectors/calendar/index.ts';
import type { Reader } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { DOES, suggests } from './words.ts';
import { type Key, type Sign, type WayArea, LEARNS_FOR, areaOf } from './types.ts';

/** So many of the newest acts of a kind are read. More of them say nothing else. */
const MOST = 1500;
const HOUR = 3_600_000;
const MINUTE = 60_000;
/** An option that they passed over is no refusal, and still says something. */
const PASSED = 0.5;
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
type Take = (l: Look, since: number) => Sign[];

const parsed = <T>(v: unknown): T | null => (typeof v === 'string' ? (JSON.parse(v) as T) : null);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

interface Aimed {
  act?: string;
  after?: EventChanges | null;
  before?: EventChanges | null;
  response?: string;
  attendees?: string[];
}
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
    const at = utcOf(start, l.zone);
    const [h = 0, m = 0] = localIn(at, l.zone).slice(11).split(':').map(Number);
    add({ name: 'start' }, side, h * 60 + m);
    add({ name: 'end' }, side, h * 60 + m);
    add({ name: 'day', part: String(Temporal.PlainDate.from(dayIn(at, l.zone)).dayOfWeek) });
    const long = end?.kind === 'timed' ? Math.round((utcOf(end, l.zone) - at) / MINUTE) : 0;
    // An invitation is as long as somebody else made it.
    if (isYes && !answers && long > 0 && long <= 8 * 60) add({ name: 'length' }, String(long));
  }
  const people = new Set(attendees.flatMap((h) => l.personOf(h) ?? []));
  if (people.size <= 3 && act !== 'update') for (const person of people) add({ name: 'meets', person });
  return signs;
}

/** Cards that they signed or declined, what they ordered in their own words, and what they undid. */
const acts: Take = (l, since) => {
  const rows = l.r
    .prepare(
      `SELECT a.id, a.tool, a.operation, a.target, a.offer, h.id AS thread, p.decision,
         coalesce(p.created_at, a.created_at) AS at, a.facts ->> '$.order' AS ordered,
         (SELECT max(w.created_at) FROM cards c JOIN way_presses w ON w.ref = c.id AND w.kind = 'undo'
            WHERE c.action_id = a.id AND w.device_id IN ${THEIRS}) AS undone
       FROM actions a JOIN runs x ON x.id = a.run_id JOIN threads h ON h.id = x.thread_id
         LEFT JOIN approvals p ON p.id = (SELECT q.id FROM approvals q WHERE q.action_id = a.id
           AND q.device_id IN ${THEIRS} ORDER BY q.created_at DESC LIMIT 1)
       WHERE a.space = ?1 AND ${OPEN} AND a.created_at >= ?2
         AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.action_id = a.id)
         AND (p.id IS NOT NULL OR ordered IS NOT NULL OR undone IS NOT NULL)
       ORDER BY a.created_at DESC LIMIT ${MOST}`,
    )
    .all([l.space, since]);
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
    const what = `${text(row['tool'])}.${text(row['operation'])}`;
    const { choices = [] } = parsed<{ choices?: string[] }>(row['offer']) ?? {};
    return [
      ...(row['tool'] === 'calendar' ? eventSigns(l, target as Aimed, isYes, by) : []),
      ...(DOES[what] === undefined
        ? []
        : [{ key: { name: 'do' as const, part: what }, side: isYes ? 'yes' : 'no', ...by }]),
      ...(choices.includes('always') && (decision === 'once' || decision === 'always')
        ? [{ key: { name: 'each' as const }, side: decision === 'once' ? 'yes' : 'no', ...by }]
        : []),
    ];
  });
};

const CURRENCIES: Readonly<Record<string, string>> = {
  ...{ '€': 'eur', eur: 'eur', euro: 'eur', euros: 'eur', $: 'usd', usd: 'usd', dollars: 'usd' },
  ...{ '£': 'gbp', gbp: 'gbp', pounds: 'gbp', chf: 'chf' },
};
const COIN = '[€$£]|(?:eur|euros?|usd|dollars|gbp|pounds|chf)(?![a-z])';
const PRICE = new RegExp(`(${COIN})\\s?(\\d[\\d.,]*)|(\\d[\\d.,]*)\\s?(${COIN})`, 'gi');
/** "1,299.50" and "1.299,50" are the same amount. */
function numberIn(written: string): number {
  const plain = written.replace(/[.,]+$/, '');
  const cents = /[.,](\d{1,2})$/.exec(plain);
  const whole = (cents === null ? plain : plain.slice(0, -cents[0].length)).replace(/[.,]/g, '');
  return Number(`${whole}.${cents?.[1] ?? '0'}`);
}
export function pricesIn(words: string): { n: number; currency: string }[] {
  return [...words.matchAll(PRICE)].flatMap(([, before, a, b, after]) => {
    const currency = CURRENCIES[(before ?? after ?? '').toLowerCase()];
    const n = numberIn(a ?? b ?? '');
    return currency === undefined || !Number.isFinite(n) ? [] : [{ n, currency }];
  });
}
const CLOCK = /(?<![\d.:])(\d{1,2})(?:[:.](\d{2}))?\s?(am|pm)(?!\w)|(?<![\d.:])(\d{1,2}):(\d{2})(?![\d:])/i;
function clockIn(words: string): number | null {
  const [, h12, m12 = '0', half, h24, m24 = '0'] = CLOCK.exec(words) ?? [];
  const minutes = h12 === undefined ? Number(m24) : Number(m12);
  if (minutes > 59) return null;
  if (h12 !== undefined) return (Number(h12) % 12) * 60 + (half?.toLowerCase() === 'pm' ? 720 : 0) + minutes;
  return h24 === undefined || Number(h24) > 23 ? null : Number(h24) * 60 + minutes;
}
const MEETS = /\b(?:meet|meeting|call|appointment|event|invit\w+|slot|calendar)\b/i;
const YES = /^\s*(?:yes|ok|okay|sure|please do|do it|go ahead|book it|buy it|order it)\b/i;
const NO = /^\s*(?:no|nope|don't|do not|not now|leave it|skip)\b/i;

/** What an answer on a question card says of prices, times and lengths. The words of the options are read by code alone. */
export function answerSigns(
  { prompt, options = [], answer }: Pick<QuestionCard, 'prompt' | 'options' | 'answer'>,
  by: Pick<Sign, 'at' | 'ref' | 'threadId'>,
): Sign[] {
  if (answer === undefined) return [];
  const signs: Sign[] = [];
  const priced = options.map((o) => ({ o, prices: pricesIn(o) })).filter((x) => x.prices.length === 1);
  const chosen = priced.find((x) => x.o === answer)?.prices[0];
  const all = priced.flatMap((x) => x.prices).map((p) => p.n);
  const isOne = new Set(priced.map((x) => x.prices[0]?.currency)).size === 1;
  if (chosen !== undefined && isOne && new Set(all).size > 1) {
    const side = chosen.n === Math.min(...all) ? 'low' : chosen.n === Math.max(...all) ? 'high' : 'middle';
    signs.push({ key: { name: 'price' }, side, ...by });
  }
  const [asked, ...more] = pricesIn(prompt);
  const said = YES.test(answer) ? 'yes' : NO.test(answer) ? 'no' : null;
  if (asked !== undefined && more.length === 0 && said !== null)
    signs.push({ key: { name: 'amount', part: asked.currency }, side: said, n: asked.n, ...by });
  if (!MEETS.test(prompt)) return signs;
  const timed = options.flatMap((o) => ({ o, n: clockIn(o) })).filter((x) => x.n !== null);
  if (timed.length > 1 && timed.some((x) => x.o === answer))
    for (const { o, n } of timed)
      for (const name of ['start', 'end'] as const)
        signs.push({
          ...{ key: { name }, side: o === answer ? 'yes' : 'no', n: n ?? 0, ...by },
          ...(o === answer ? {} : { weight: PASSED }),
        });
  const long =
    /^\s*(\d{2,3})\s?min/i.exec(answer)?.[1] ?? (/^\s*(?:1|one|an) hour\b/i.test(answer) ? '60' : null);
  if (long !== null) signs.push({ key: { name: 'length' }, side: String(Number(long)), ...by });
  return signs;
}
const answers: Take = (l, since) =>
  l.r
    .prepare(
      `SELECT c.id, c.body, c.resolved_at, h.id AS thread FROM cards c JOIN threads h ON h.id = c.thread_id
       WHERE c.kind = 'question' AND c.created_at >= ?2 AND h.space = ?1 AND ${OPEN} AND c.created_by = 'bot'
         AND c.state = 'resolved' AND c.resolved_by IN ${THEIRS} ORDER BY c.created_at DESC LIMIT ${MOST}`,
    )
    .all([l.space, since])
    .flatMap((c) => {
      const body = parsed<QuestionCard>(c['body']);
      if (body === null || typeof body.prompt !== 'string') return [];
      const by = { at: Number(c['resolved_at']), ref: String(c['id']), threadId: String(c['thread']) };
      return answerSigns(body, by);
    });

export const bucketOf = (tookMs: number): string =>
  tookMs <= HOUR ? 'hour' : tookMs <= 24 * HOUR ? 'day' : 'later';

/** Whom they answer, and how soon. A draft that lapsed was left, and one that they threw away was turned down. */
const drafts: Take = (l, since) =>
  l.r
    .prepare(
      `SELECT d.id, d.state, d.created_at, d.newest_message_id, d.context, h.id AS thread, c.resolved_at,
         c.resolved_by IN ${THEIRS} AS by_them,
         (SELECT max(p.created_at) FROM approvals p WHERE p.action_id = d.action_id AND p.decision <> 'deny'
            AND p.device_id IN ${THEIRS}) AS signed
       FROM drafts d JOIN threads h ON h.id = d.thread_id JOIN cards c ON c.id = d.card_id
       WHERE d.space = ?1 AND ${OPEN} AND d.created_at >= ?2 AND d.state IN ('sent', 'discarded', 'expired')
       ORDER BY d.created_at DESC LIMIT ${MOST}`,
    )
    .all([l.space, since])
    .flatMap((d): Sign[] => {
      const { recipients = [] } = parsed<{ recipients?: { handle: string }[] }>(d['context']) ?? {};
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
        ...(isReply
          ? [
              {
                ...{ key: { name: 'left' as const, person }, side: isSent ? 'yes' : 'no', ...by },
                ...(d['state'] === 'expired' ? { weight: PASSED } : {}),
              },
            ]
          : []),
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
         UNION SELECT run_id FROM actions WHERE tool = 'browser' AND created_at >= ?2)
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
 * down, so what is purged or taken back with a device is gone from here in the same moment.
 */
export function signsOf(l: Look, areas: readonly WayArea[]): Sign[] {
  const since = l.now - LEARNS_FOR;
  return FROM.filter((f) => f.areas.some((a) => areas.includes(a)))
    .flatMap((f) => f.take(l, since))
    .filter((s) => areas.includes(areaOf(s.key)));
}
