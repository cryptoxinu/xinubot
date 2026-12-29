import { randomUUID } from 'node:crypto';
import type { TextWorkDestination } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { putNotice } from '../../engine/health.ts';
import { epochOf, isPaused, readRun } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { Host } from '../../host.ts';
import { sameJson } from '../../policy/case.ts';
import { ownerSaid } from '../../policy/owner-said.ts';
import { hasStanding } from '../../policy/standing-order.ts';
import { standingIn } from '../../scheduler/acts.ts';
import { inForce } from '../../scheduler/holds.ts';
import { digestFor } from '../../scheduler/right.ts';
import { readStored } from '../../scheduler/rows.ts';
import type { Row, Tx } from '../../store/index.ts';
import { IN_FORCE } from '../../unlock/ordered-work.ts';
import { isLockOn } from '../../unlock/settings.ts';
import type { TextConnector } from './connector.ts';
import { isNew, people } from './members.ts';
import { DAY, offer } from './orders.ts';
import { textLimits } from './text-schedule.ts';
import { chatFor } from './voices.ts';

const ROUTINES = `SELECT DISTINCT a.bot,a.slug,a.space,a.own_id,a.approved_version,a.approved_digest,s.message_id,s.account,
  (SELECT run_id FROM messages WHERE id=s.message_id) AS run_id,d.id AS device_id FROM ${IN_FORCE} AND a.enabled=1 AND a.approved_version=a.version AND k.state='active'
  AND EXISTS(SELECT 1 FROM messages m WHERE m.id=s.message_id AND m.run_id IS NOT NULL)
  AND d.state='enrolled' AND d.is_owners=1 AND s.tool='draft_message' AND s.operation='send'
  AND EXISTS (SELECT 1 FROM accounts ac WHERE ac.id=s.account AND ac.kind='apple_messages' AND ac.space=a.space)
  AND NOT EXISTS (SELECT 1 FROM text_orders x WHERE x.own_id=a.own_id AND x.revision=a.approved_version)`;

function plan(h: Host, row: Row) {
  const bot = String(row['bot']);
  const slug = String(row['slug']);
  const account = String(row['account']);
  return h.store.readTx((r) => {
    const a = inForce({ home: () => h.port('homeRepo') }, r, { bot, slug });
    const current = readStored(r, { bot, slug });
    if (
      a === null ||
      current.authority === null ||
      digestFor(r, bot, a, current.authority.by) !== row['approved_digest']
    )
      return null;
    const acts = standingIn(a).filter((x) => x.only?.text !== undefined);
    const terms = acts[0]?.only?.text;
    if (
      !terms ||
      acts.some(
        (x) =>
          x.account !== account ||
          !hasStanding(r, { bot, automation: slug }, x) ||
          !sameJson({ ...x.only?.text, chat: null }, { ...terms, chat: null }),
      )
    )
      return null;
    const limits = textLimits(a, terms, acts.length, ownerZone(r), h.clock.now());
    if (limits === null) return null;
    return { acts, terms, limits };
  });
}

async function places(texts: TextConnector, row: Row, acts: NonNullable<ReturnType<typeof plan>>['acts']) {
  const account = texts.row(String(row['account']), String(row['space']));
  const all: TextWorkDestination[] = [];
  for (const act of acts) {
    const participants = people(act.people);
    const group = participants.length > 1;
    let chat = act.only?.text?.chat;
    if (group) {
      if (!chat) return null;
      await texts.readGroupNames(account);
      if (!texts.groupNames(account.id).some((g) => g.handle === chat)) return null;
    }
    if (chat === undefined) chat = (await chatFor(texts, account.id, participants)).chat;
    const live = await texts.chat(account, chat);
    if (
      !live ||
      isNew(chat) ||
      live.group !== group ||
      !sameJson(people(live.members), participants) ||
      all.some((p) => p.chat === chat)
    )
      return null;
    all.push({ account: account.id, binding: account.binding, chat, participants, group });
  }
  return all;
}

/** An unsupported plan gets a single explanation in its setup thread, never one question per firing. */
function uncovered(t: Tx, row: Row): void {
  const key = sha256Hex(JSON.stringify([row['own_id'], row['approved_version']]));
  const code = 'text_setup_' + key;
  if (t.prepare("SELECT 1 FROM cards WHERE kind='notice' AND body ->> '$.code'=?").get([code])) return;
  const threadId = readRun(t, String(row['run_id'])).threadId;
  putNotice(t, {
    threadId,
    code,
    text: 'Scheduled texts are paused. I could not match all the chats, words and times to one order. Check Messages and update the routine with each destination, the wording and when to send.',
  });
}

export async function routines(h: Host, texts: TextConnector): Promise<void> {
  const rows = h.store.readTx((r) => (isLockOn(r) && !isPaused(r) ? r.prepare(ROUTINES).all() : []));
  for (const row of rows) {
    const p = plan(h, row);
    let destinations: TextWorkDestination[] | null = null;
    try {
      if (p) destinations = await places(texts, row, p.acts);
    } catch (e) {
      if (!(
        e instanceof XinuError &&
        (e.code === 'invalid_argument' || e.code === 'unsupported' || e.code === 'not_found')
      ))
        throw e;
    }
    h.store.tx((t) => {
      const now = h.clock.now();
      const current = t
        .prepare(ROUTINES + ' AND a.own_id=? AND s.message_id=? AND a.approved_digest=? AND s.account=?')
        .get([
          String(row['own_id']),
          String(row['message_id']),
          String(row['approved_digest']),
          String(row['account']),
        ]);
      if (!current || !isLockOn(t) || isPaused(t)) return;
      const setup = readRun(t, String(row['run_id']));
      const said = ownerSaid(t, setup, now)?.find(
        (m) =>
          m.id === row['message_id'] && m.deviceId === row['device_id'] && m.isHere && m.isProved && !m.isCut,
      );
      const first = destinations?.[0];
      const exact = p?.terms.exact;
      if (!said || !p || !destinations || !first || (exact !== undefined && !said.text.includes(exact)))
        return uncovered(t, row);
      const made = offer(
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
          space: String(row['space']),
          deviceId: said.deviceId,
          epoch: epochOf(t),
          ...first,
          destinations,
          ...p.limits,
          ...(exact === undefined ? {} : { exactText: exact, exactSha256: sha256Hex(exact) }),
          issuedAt: now,
          expiresAt: now + 180 * DAY,
        },
        String(row['own_id']),
      );
      if (!made) uncovered(t, row);
    });
  }
}
