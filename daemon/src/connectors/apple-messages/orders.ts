import { randomUUID } from 'node:crypto';
import type { Json, JsonObject, SendTarget, TextWorkOrder } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { intentIn } from '../../engine/intent.ts';
import { epochOf, isPaused, readRun } from '../../engine/rows.ts';
import type { Host } from '../../host.ts';
import { SEND } from '../../outbound/facts.ts';
import { ownerSaid } from '../../policy/owner-said.ts';
import { TEXT_WORK } from '../../policy/text-work.ts';
import type { Tx } from '../../store/index.ts';
import { threadRecord } from '../../store/thread-record.ts';
import { putNotice } from '../../engine/health.ts';
import { ownerZone } from '../../engine/zone.ts';
import { isLockOn } from '../../unlock/settings.ts';
import type { TextConnector } from './connector.ts';
import { isNew, isText } from './members.ts';
import { textFacts, textSubjects } from './send.ts';

export const DAY = 86_400_000;
const bodyOf = (o: TextWorkOrder): string => canonicalJson(o as unknown as Json);
export function wake(t: Tx, message: string): void {
  const row = t
    .prepare('SELECT h.* FROM threads h JOIN messages m ON h.id=m.thread_id WHERE m.id=?')
    .get([message]);
  if (row !== undefined)
    t.append({ type: 'thread.updated', threadId: String(row['id']), payload: { thread: threadRecord(row) } });
}

export function offer(t: Tx, o: TextWorkOrder, ownId: string | null, renewal = false): boolean {
  if (
    !TEXT_WORK.open ||
    !isLockOn(t) ||
    isPaused(t) ||
    o.epoch !== epochOf(t) ||
    o.purpose.length > 2048 ||
    o.purpose === ''
  )
    return false;
  const message = t
    .prepare('SELECT thread_id FROM messages WHERE id=? AND device_id=?')
    .get([o.messageId, o.deviceId]);
  if (
    message === undefined ||
    [
      o.purpose,
      o.chat,
      ...o.participants,
      o.exactText ?? '',
      o.schedule ?? '',
      ...(o.destinations ?? []).flatMap((d) => [d.chat, ...d.participants]),
    ].some((value) => t.clean(value, String(message['thread_id'])) !== value)
  )
    return false;
  const work = sha256Hex(canonicalJson([o.bot, o.space, o.scope, o.workId, ownId, o.revision]));
  const previous = t
    .prepare(
      'SELECT state, renewal, expires_at FROM text_orders WHERE work=? ORDER BY created_at DESC LIMIT 1',
    )
    .get([work]);
  if (
    renewal
      ? previous === undefined ||
        (previous['state'] !== 'active' &&
          !(
            previous['state'] === 'pending' &&
            previous['renewal'] === 1 &&
            Number(previous['expires_at']) <= o.issuedAt
          )) ||
        Number(previous['expires_at']) > o.issuedAt + DAY
      : previous !== undefined
  )
    return false;
  t.prepare(
    `INSERT INTO text_orders(id,work,own_id,revision,account,space,device_id,message_id,body,state,renewal,expires_at,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?,?)`,
  ).run([
    o.orderId,
    work,
    ownId,
    o.revision,
    o.account,
    o.space,
    o.deviceId,
    o.messageId,
    bodyOf(o),
    Number(renewal),
    o.expiresAt,
    o.issuedAt,
  ]);
  wake(t, o.messageId);
  return true;
}

/** Ask the shared reader as soon as a real chat is known. It makes no decision about the final payload. */
export async function resolved(
  h: Host,
  texts: TextConnector,
  target: SendTarget,
  by: { runId: string; stepId: string },
  brief: string,
  verbatim: string[],
): Promise<void> {
  if (
    !TEXT_WORK.open ||
    !isText(target) ||
    isNew(target.chat) ||
    target.attachments.length ||
    verbatim.length > 1
  )
    return;
  const { store, clock } = h;
  const intentId = store.readTx((r) => (isLockOn(r) && !isPaused(r) ? intentIn(r, by.runId) : null));
  if (intentId === null || !intentId.startsWith('msg:')) return;
  const account = texts.row(target.account);
  const facts = await textFacts({ store: () => store, texts })(target);
  const place = target as unknown as JsonObject;
  const [exact] = verbatim;
  const answer = await h.port('ownerOrder').of({
    ...SEND,
    ...facts,
    runId: by.runId,
    stepId: by.stepId,
    intentId,
    account: account.id,
    machine: 'host',
    target: place,
    effect: 'external_effect',
    subject: textSubjects(place)[0] ?? null,
    risks: [],
    payload: new TextEncoder().encode(exact ?? brief),
  });
  if (answer.answer !== 'ordered' || intentId !== 'msg:' + answer.message) return;
  store.tx((t) => {
    const run = readRun(t, by.runId);
    const now = clock.now();
    const said = ownerSaid(t, run, now)?.find(
      (m) => m.id === answer.message && m.isHere && m.isProved && !m.isCut,
    );
    if (
      said === undefined ||
      said.at + DAY <= now ||
      run.space !== account.space ||
      intentIn(t, run.id) !== intentId
    )
      return;
    if (exact !== undefined && (!exact || !said.text.includes(exact))) return;
    offer(
      t,
      {
        v: 1,
        kind: 'text_work',
        orderId: randomUUID(),
        scope: 'once',
        workId: run.rootId,
        revision: 1,
        workDigest: sha256Hex(said.text),
        messageId: said.id,
        purpose: said.text,
        bot: run.bot,
        space: run.space,
        deviceId: said.deviceId,
        epoch: epochOf(t),
        account: account.id,
        binding: account.binding,
        participants: target.participants,
        chat: target.chat,
        group: facts.textGroup === true,
        destinations: [
          {
            account: account.id,
            binding: account.binding,
            chat: target.chat,
            participants: target.participants,
            group: facts.textGroup === true,
          },
        ],
        timeZone: ownerZone(t),
        total: 1,
        perRun: 1,
        perDay: 1,
        issuedAt: said.at,
        expiresAt: said.at + DAY,
        ...(exact === undefined ? {} : { exactText: exact, exactSha256: sha256Hex(exact) }),
      },
      null,
    );
  });
}

export function renew(t: Tx, now: number): void {
  const due = t
    .prepare(
      `SELECT x.*,m.thread_id FROM text_orders x JOIN messages m ON m.id=x.message_id
      WHERE x.own_id IS NOT NULL AND ((x.state='active' AND x.expires_at<=?1)
        OR (x.state='pending' AND x.renewal=1 AND x.expires_at<=?2))`,
    )
    .all([now + DAY, now]);
  for (const row of due) {
    const order = JSON.parse(String(row['body'])) as TextWorkOrder;
    const offered = offer(
      t,
      { ...order, orderId: randomUUID(), issuedAt: now, expiresAt: now + 180 * DAY },
      String(row['own_id']),
      true,
    );
    if (row['state'] !== 'active') continue;
    const ended = order.expiresAt <= now;
    if (ended || offered)
      putNotice(t, {
        threadId: String(row['thread_id']),
        code: ended ? 'text_order_expired' : 'text_order_expiring',
        text: ended
          ? 'Your scheduled text order ended. Open Text orders and sign the renewal to start again.'
          : 'Your scheduled text order ends within a day. Open Text orders and sign the renewal to keep sending.',
      });
  }
  t.prepare(
    "UPDATE text_orders SET state='ended',body=NULL,signature=NULL WHERE state IN ('pending','active') AND expires_at<=?",
  ).run([now]);
}
