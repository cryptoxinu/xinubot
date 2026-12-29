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
import { IN_FORCE } from '../../unlock/ordered-work.ts';
import { isLockOn } from '../../unlock/settings.ts';
import type { TextConnector } from './connector.ts';
import { isNew, isText, people } from './members.ts';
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

export function offer(t: Tx, o: TextWorkOrder, ownId: string | null, renewal = false): void {
  if (
    !TEXT_WORK.open ||
    !isLockOn(t) ||
    isPaused(t) ||
    o.epoch !== epochOf(t) ||
    o.purpose.length > 2048 ||
    o.purpose === ''
  )
    return;
  const message = t
    .prepare('SELECT thread_id FROM messages WHERE id=? AND device_id=?')
    .get([o.messageId, o.deviceId]);
  if (
    message === undefined ||
    [o.purpose, o.chat, ...o.participants].some(
      (value) => t.clean(value, String(message['thread_id'])) !== value,
    )
  )
    return;
  const work = sha256Hex(canonicalJson([o.bot, o.space, o.scope, o.workId, ownId, o.revision]));
  const previous = t
    .prepare('SELECT state, expires_at FROM text_orders WHERE work=? ORDER BY created_at DESC LIMIT 1')
    .get([work]);
  if (
    renewal
      ? previous?.['state'] !== 'active' || Number(previous['expires_at']) > o.issuedAt + DAY
      : previous !== undefined
  )
    return;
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
        perRun: 1,
        perDay: 1,
        issuedAt: said.at,
        expiresAt: said.at + DAY,
        ...(exact === undefined ? {} : { exactSha256: sha256Hex(exact) }),
      },
      null,
    );
  });
}

// A standing right with only individual handles does not prove the owner named a particular group.
const ROUTINES = `SELECT a.bot,a.slug,a.space,a.own_id,a.approved_version,a.approved_digest,s.people,s.message_id,s.account,
  (SELECT run_id FROM messages WHERE id=s.message_id) AS run_id,d.id AS device_id FROM ${IN_FORCE} AND a.enabled=1 AND a.approved_version=a.version AND k.state='active'
  AND EXISTS(SELECT 1 FROM messages m WHERE m.id=s.message_id AND m.run_id IS NOT NULL)
  AND d.state='enrolled' AND d.is_owners=1 AND s.tool='draft_message' AND s.operation='send'
  AND EXISTS (SELECT 1 FROM accounts ac WHERE ac.id=s.account AND ac.kind='apple_messages' AND ac.space=a.space)
  AND NOT EXISTS (SELECT 1 FROM text_orders x WHERE x.own_id=a.own_id AND x.revision=a.approved_version)
  AND (SELECT count(*) FROM standing_orders z WHERE z.own_id=s.own_id AND z.revoked_at IS NULL AND z.tool=s.tool AND z.operation=s.operation)=1`;

export async function routines(h: Host, texts: TextConnector): Promise<void> {
  const { store, clock } = h;
  const rows = store.readTx((r) => (isLockOn(r) && !isPaused(r) ? r.prepare(ROUTINES).all() : []));
  for (const row of rows) {
    const handles = people(JSON.parse(String(row['people'])) as string[]);
    if (handles.length !== 1) continue;
    const account = texts.row(String(row['account']), String(row['space']));
    const [chat, ...others] = await texts.with(account, handles);
    if (chat === undefined || others.length !== 0 || chat.group) continue;
    store.tx((t) => {
      const now = clock.now();
      const current = t
        .prepare(ROUTINES + ' AND a.own_id=? AND s.message_id=? AND a.approved_digest=?')
        .get([String(row['own_id']), String(row['message_id']), String(row['approved_digest'])]);
      if (current === undefined || current['people'] !== row['people'] || current['account'] !== account.id)
        return;
      const setup = readRun(t, String(row['run_id']));
      const said = ownerSaid(t, setup, now)?.find(
        (m) =>
          m.id === row['message_id'] && m.deviceId === row['device_id'] && m.isHere && m.isProved && !m.isCut,
      );
      if (said === undefined) return;
      offer(
        t,
        {
          v: 1,
          kind: 'text_work',
          orderId: randomUUID(),
          scope: 'routine',
          workId: String(row['slug']),
          revision: Number(row['approved_version']),
          workDigest: String(row['approved_digest']),
          messageId: said.id,
          purpose: said.text,
          bot: String(row['bot']),
          space: account.space,
          deviceId: said.deviceId,
          epoch: epochOf(t),
          account: account.id,
          binding: account.binding,
          participants: handles,
          chat: chat.chat,
          group: false,
          perRun: 1,
          perDay: 1,
          issuedAt: now,
          expiresAt: now + 180 * DAY,
        },
        String(row['own_id']),
      );
    });
  }
}

export function renew(t: Tx, now: number): void {
  for (const row of t
    .prepare(
      `SELECT * FROM text_orders WHERE state='active' AND own_id IS NOT NULL AND expires_at<=?
    AND NOT EXISTS(SELECT 1 FROM text_orders p WHERE p.work=text_orders.work AND p.state='pending')`,
    )
    .all([now + DAY])) {
    const order = JSON.parse(String(row['body'])) as TextWorkOrder;
    offer(
      t,
      { ...order, orderId: randomUUID(), issuedAt: now, expiresAt: now + 180 * DAY },
      String(row['own_id']),
      true,
    );
  }
}
