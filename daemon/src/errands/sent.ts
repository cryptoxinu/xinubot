import type { ErrandsAnswer, ErrandsQuery, SentItem } from '@xinu/proto';
import type { Row, Tx } from '../store/index.ts';

// The log is a projection, never a second store of what went out. Read the text on the matching
// card only. A later draft is not evidence of what an earlier attempt said.
const HISTORY = `
WITH acts AS (
  SELECT a.id, a.space, a.bot, r.thread_id, coalesce(d.card_id,n.id) AS card_id,
    coalesce(a.dispatched_at, a.created_at) AS at, CASE WHEN n.id IS NOT NULL AND a.state='confirmed' THEN 'calendar_undo'
    WHEN a.tool='calendar' AND a.state='confirmed' THEN 'calendar_done'
    WHEN a.tool='browser' AND a.state='confirmed' AND (a.receipt ->> '$.ref.unseen' = 1 OR a.receipt ->> '$.ref.outcome'='unverified' OR a.receipt ->> '$.ref.answer'='unseen') THEN 'web_unseen'
    WHEN a.tool='browser' AND a.state='confirmed' THEN 'web_done' ELSE a.state END AS state,
    a.authorised_by AS authority,
    a.facts ->> 'order' AS ordered, a.receipt, a.receipt_level, a.undo_until,
    a.tool, a.operation, a.target, c.body ->> 'text' AS words
  FROM actions a JOIN runs r ON r.id = a.run_id
    LEFT JOIN drafts d ON d.action_id = a.id
    LEFT JOIN cards c ON c.id = d.card_id AND c.kind = 'draft'
    LEFT JOIN cards n ON a.tool='calendar' AND n.action_id=a.id AND n.kind='notice' AND n.state='open'
      AND n.body ->> 'code'='calendar_changed' AND EXISTS (
        SELECT 1 FROM cursors u WHERE u.account_id=a.account AND u.stream='card:' || n.id
        AND json_valid(u.position) AND u.position ->> '$.action'=a.id AND u.position ->> '$.binding'=a.binding
        AND u.position ->> '$.asked' IS NULL)
  WHERE a.target ->> 'purged' IS NULL AND (
    a.state IN ('confirmed','dispatched','unconfirmed') OR
    (a.state = 'approved' AND a.undo_until > $now AND d.card_id IS NOT NULL)
  ) AND (
    (a.tool = 'draft_message' AND a.operation = 'send') OR
    (a.tool = 'browser' AND a.operation = 'act' AND a.target ->> 'class' IN ('write','order','sign','unclassified')) OR
    (a.tool = 'calendar' AND a.operation IN ('create','update','respond','delete'))
  )
  UNION ALL
  SELECT h.id, d.space, d.bot, d.thread_id, c.id, coalesce(h.ended_at,h.at), h.state,
    'hand', NULL, NULL, NULL, NULL, 'draft_message', 'send', c.body -> 'target', nullif(c.body ->> 'text','')
    FROM handoffs h JOIN drafts d ON d.id = h.draft_id LEFT JOIN cards c ON c.id = coalesce(
      (SELECT s.id FROM cards s WHERE s.kind='draft' AND s.body ->> '$.settles.handoffId'=h.id
        AND s.body ->> 'rev'=h.rev AND s.body ->> 'draftId'=h.draft_id ORDER BY s.rowid DESC LIMIT 1),
      CASE WHEN d.rev=h.rev THEN d.card_id END) AND c.body ->> 'rev'=h.rev
    WHERE h.state IN ('reported','seen','unknown') AND d.target ->> 'purged' IS NULL AND d.text_blob NOT LIKE 'purged:%'
), history AS (
  SELECT id, space, bot, thread_id, card_id, at, state, authority, ordered, receipt_level, undo_until,
    CASE tool WHEN 'browser' THEN coalesce(nullif(target ->> 'control',''), 'Web form')
      WHEN 'calendar' THEN 'Calendar · ' || operation || ' · ' || coalesce(target ->> 'title','')
      ELSE coalesce((target ->> 'subject') || ' · ', '') || coalesce(words,'Message') END AS what,
    CASE tool WHEN 'browser' THEN target ->> 'origin'
      WHEN 'calendar' THEN coalesce((SELECT group_concat(value, ', ') FROM json_each(target, '$.attendees')
       ), target ->> 'calendar') || coalesce(' · ' || (SELECT group_concat(value, ', ') FROM json_each(target, '$.rooms')), '')
      ELSE coalesce(target ->> 'conversation', (SELECT group_concat(value, ', ') FROM (
        SELECT value FROM json_each(acts.target, '$.to') UNION ALL SELECT value FROM json_each(acts.target, '$.cc')
        UNION ALL SELECT value FROM json_each(acts.target, '$.bcc') UNION ALL SELECT value FROM json_each(acts.target, '$.participants')
      )), target ->> 'chat') END AS recipient,
    coalesce(receipt ->> '$.ref.messageId', receipt ->> '$.ref.eventId', receipt ->> '$.ref.id',
             receipt ->> '$.ref.ts', receipt ->> '$.ref.reference') AS reference
  FROM acts
  UNION ALL
  SELECT e.id, e.space, e.bot, e.thread_id, e.card_id, coalesce(e.pressed_at, max(l.created_at)),
    coalesce(e.resolved, CASE WHEN e.pressed_at IS NOT NULL OR e.state='refused_by_site' THEN e.state
      WHEN max(l.state = 'unknown' OR l.state = 'dispatched') THEN 'uncertain_fill' ELSE 'filled' END),
    CASE WHEN e.signed_rev IS NOT NULL THEN 'approval:' ELSE 'policy' END, NULL, NULL, NULL,
    e.purpose || coalesce(' · ' || (SELECT group_concat(DISTINCT x.label) FROM errand_lines x
        WHERE x.errand_id=e.id AND x.rev=e.rev AND x.state!='planned' AND x.label<>''),''), e.origin, e.reference
  FROM errands e LEFT JOIN errand_releases l ON l.errand_id = e.id AND l.state <> 'planned'
  WHERE e.origin <> '' AND (e.pressed_at IS NOT NULL OR e.state='refused_by_site' OR l.errand_id IS NOT NULL) GROUP BY e.id
  UNION ALL
  SELECT action_id, space, bot, thread_id, card_id, dialling_at, coalesce(outcome, state),
    'approval:', NULL, NULL, NULL, request ->> 'asks', request ->> 'business', note
    FROM calls WHERE dialling_at IS NOT NULL AND request ->> 'business' IS NOT NULL
)
SELECT h.* FROM history h JOIN threads t ON t.id = h.thread_id
WHERE (t.private_to IS NULL OR t.private_to = $device) AND ($space IS NULL OR h.space = $space)
 AND ($before IS NULL OR (h.at, h.id) < ($before, $cursor))
 AND ($q = '' OR instr(xinu_fold(coalesce(what,'') || ' ' || coalesce(recipient,'') || ' ' || coalesce(reference,'')), xinu_fold($q)) > 0)
ORDER BY h.at DESC, h.id DESC LIMIT $limit`;

function authority(r: Row): string {
  const by = String(r['authority']);
  if (by.startsWith('approval:')) return 'You approved it';
  if (by.startsWith('answer:')) return 'You answered a question';
  if (by === 'hand') return 'You took over';
  if (r['ordered'] !== null) return 'You asked for it in the talk';
  return by.startsWith('grant:') ? 'Your standing permission' : 'Your rules allowed it';
}

const results: Record<string, string> = {
  confirmed: 'Sent',
  calendar_undo: 'Calendar changed · Open in talk to undo',
  calendar_done: 'Calendar changed',
  web_unseen: 'Sent, no answer seen',
  web_done: 'Web action completed',
  dispatched: 'Started',
  approved: 'Waiting to send',
  reported: 'You said it went',
  seen: 'Found in Sent',
  filled: 'Filled in only',
  uncertain_fill: 'May have filled in fields',
  accepted: 'Accepted by the site',
  refused_by_site: 'Declined by the site',
  arrived: 'You confirmed it arrived',
  not_arrived: 'You said it did not arrive',
  done: 'Call ended',
  busy: 'Line busy',
  no_answer: 'No answer',
  connected: 'Connected',
  dialling: 'Calling',
};

function item(r: Row): SentItem {
  const level = r['receipt_level'];
  const evidence =
    level === 'read_back' ? 'Checked with the service' : level === 'submitted' ? 'Submitted' : '';
  const receipt = [evidence, r['reference']].filter(Boolean).join(' · ');
  return {
    id: String(r['id']),
    bot: String(r['bot']),
    space: String(r['space']),
    threadId: String(r['thread_id']),
    at: Number(r['at']),
    what: String(r['what'] ?? 'Message').slice(0, 4000),
    recipient: String(r['recipient'] ?? 'Recipient unknown').slice(0, 2000),
    authority: authority(r),
    result: results[String(r['state'])] ?? 'Outcome unknown',
    ...(receipt && { receipt: receipt.slice(0, 500) }),
    ...(typeof r['card_id'] === 'string' && { cardId: r['card_id'] }),
    ...(r['state'] === 'approved' && { undoUntil: Number(r['undo_until']) }),
  };
}

export function sentPage(t: Tx, q: ErrandsQuery, device: string, now: number): ErrandsAnswer {
  const limit = Math.min(50, q.limit ?? 30);
  const rows = t.prepare(HISTORY).all({
    device,
    now,
    space: q.space ?? null,
    before: q.before ?? null,
    cursor: q.cursor ?? '',
    q: q.q?.trim() ?? '',
    limit: limit + 1,
  });
  return { errands: [], sent: rows.slice(0, limit).map(item), more: rows.length > limit };
}
