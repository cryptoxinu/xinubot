import type { SlackTarget } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import { noticeThread, putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Grants } from '../../policy/types.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import { sourceRef } from '../shared/handles.ts';
import { configOf } from './access.ts';
import { type Change, type Readers, changesIn, digestOf } from './members.ts';
import type { Audience, Conversation } from './types.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

// Who read a conversation when a post for it was written. It stands in `cursors`, as ids alone, so it goes with its account.
// When somebody has come or gone since, what the owner allowed there waits for them again, and they are told by name (rule 20).

const STREAM = 'slack.audience';
/** Several drafts for one conversation can wait, each written for the people of its time. */
const MOST_KEPT = 4;
/** In a larger conversation people come and go each day, and only a guest or an outsider is news there. */
const SMALL = 20;
/** Of more people than this the ids are not kept, and the owner reads only that it has changed. */
const MOST_IDS = 1000;

/** What the card of a draft says of whoever reads it (rules 17 and 18), also where they are too many to be kept. */
export interface Seen {
  /** `#team`, or the name of the other person. */
  place: string;
  kind: Conversation['kind'];
  /** Beside the owner. */
  others: number;
  outsiders: number;
  /** Another company can read it, whether one of them is there or not. */
  isShared: boolean;
}
interface Kept {
  digest: string;
  audience: Audience | null;
  seen: Seen;
  /** The digests of targets of which the owner was told that this is different. That is said once. */
  told?: string[];
}
export interface RecordParts {
  clock: Clock;
  store: () => Store;
  grants: () => Pick<Grants, 'suspend'>;
}
const streamOf = (conversation: string): string => `${STREAM}.${conversation}`;

function keptOf(r: Reader, account: string, conversation: string): Kept[] {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([account, streamOf(conversation)]);
  return row === undefined ? [] : (JSON.parse(String(row['position'])) as Kept[]);
}
/** Who read it when somebody last looked. Null: nobody has. */
export const lastSeen = (r: Reader, account: string, conversation: string): Seen | null =>
  keptOf(r, account, conversation).at(-1)?.seen ?? null;
/** The channels and groups that somebody has looked at, so also each for which a post was ever written. */
export const namesSeen = (r: Reader, account: string): { handle: string; name: string }[] =>
  r
    .prepare('SELECT stream, position FROM cursors WHERE account_id = ? AND stream GLOB ? ORDER BY stream')
    .all([account, streamOf('*')])
    .flatMap((row) => {
      const seen = (JSON.parse(String(row['position'])) as Kept[]).at(-1)?.seen;
      // Whoever is at the other end of a private talk has chosen their name there themself.
      return seen === undefined || seen.kind === 'dm'
        ? []
        : [{ handle: String(row['stream']).slice(streamOf('').length), name: seen.place }];
    });
const seenOf = (a: Account, { of, audience: { members, outsiders, organisations } }: Readers): Seen => ({
  ...{ place: of.kind.endsWith('dm') ? of.name : `#${of.name}`, kind: of.kind },
  others: members.filter((m) => m !== configOf(a).ownerUserId).length,
  ...{ outsiders: outsiders.length, isShared: outsiders.length + organisations.length > 0 },
});
function keep(
  t: Tx,
  { clock }: RecordParts,
  account: string,
  conversation: string,
  all: readonly Kept[],
): void {
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
  ).run([account, streamOf(conversation), JSON.stringify(all.slice(-MOST_KEPT)), clock.now()]);
}

/**
 * Notes who reads it now, and gives the digest that a target is bound to. `written`: the target that somebody wants to
 * send, so that the owner is told what is different from the people whom it was written for.
 */
export function noteAudience(
  p: RecordParts,
  a: Account,
  readers: Readers,
  written?: Pick<SlackTarget, 'audienceDigest'>,
  signed?: { audienceDigest: string; mandateId: string },
): string {
  const { of, audience, people } = readers;
  const digest = digestOf(audience);
  const before = signed?.audienceDigest;
  const mandate = signed?.mandateId;
  const moved = before !== undefined && before !== digest && mandate !== undefined;
  const known = p.store().readTx((r) => keptOf(r, a.id, of.id));
  if (
    !moved &&
    known.at(-1)?.digest === digest &&
    (written === undefined || written.audienceDigest === digest)
  )
    return digest;
  p.store().tx((t) => {
    if (findRow(t, a.id) === null) return;
    let all = keptOf(t, a.id, of.id);
    const last = all.at(-1);
    const nameOf = (id: string): string => people.get(id)?.name ?? id;
    const than = (before: Kept | undefined): Change | null =>
      before?.audience == null || before.digest === digest
        ? null
        : changesIn(before.audience, audience, nameOf);
    if (last?.digest !== digest) {
      const change = than(last);
      const isNews =
        last !== undefined &&
        (change === null ||
          change.strangers.length > 0 ||
          (change.joined.length + change.left.length > 0 && audience.members.length <= SMALL));
      // The usual exception for a large room never expands the audience of a signed thread.
      const threads = last !== undefined && suspend(t, p, a.id, of.id, isNews);
      const slim = audience.members.length <= MOST_IDS ? audience : null;
      const told = threads && last !== undefined ? [last.digest] : [];
      all = [
        ...all.filter((x) => x.digest !== digest),
        { digest, audience: slim, seen: seenOf(a, readers), told },
      ];
      keep(t, p, a.id, of.id, all);
      if (threads) tell(t, a, of.id, of.name, change?.lines ?? [], true);
    }
    // The room may already have been read by another task while this sheet was still awaiting a signature.
    if (moved) {
      const rows = t
        .prepare(
          "SELECT id FROM grants WHERE mandate_id = ? AND state = 'in_force' AND json_extract(subject,'$.account') = ?",
        )
        .all([mandate, a.id]);
      for (const row of rows) p.grants().suspend(t, String(row['id']), 'audience_changed');
      if (rows.length > 0)
        tell(t, a, of.id, of.name, than(all.find((x) => x.digest === before))?.lines ?? [], true);
    }
    const now = all.at(-1);
    if (written === undefined || written.audienceDigest === digest || now === undefined) return;
    const { told = [] } = now;
    if (told.includes(written.audienceDigest)) return;
    keep(t, p, a.id, of.id, [
      ...all.slice(0, -1),
      { ...now, told: [...told, written.audienceDigest].slice(-20) },
    ]);
    const change = than(all.find((x) => x.digest === written.audienceDigest));
    tell(t, a, of.id, of.name, change?.lines ?? []);
  });
  return digest;
}
function suspend(t: Tx, p: RecordParts, account: string, conversation: string, room: boolean): boolean {
  const rows = t
    .prepare(
      `SELECT id, json_extract(subject, '$.conversation') AS place FROM grants
       WHERE state = 'in_force' AND json_extract(subject, '$.account') = ?1
         AND ((?3 AND place = ?2) OR instr(place, ?2 || '/') = 1) ORDER BY id`,
    )
    .all([account, conversation, room ? 1 : 0]);
  for (const { id } of rows) p.grants().suspend(t, String(id), 'audience_changed');
  return rows.some((r) => r['place'] !== conversation);
}
function tell(
  t: Tx,
  a: Account,
  conversation: string,
  name: string,
  lines: readonly string[],
  threads = false,
): void {
  const threadId = noticeThread(t, [a.space]);
  if (threadId === null) return;
  const what = lines.length === 0 ? 'Who can read it has changed.' : lines.join(' ');
  putNotice(t, {
    ...{ code: 'slack_audience_changed', threadId },
    text: threads
      ? `I paused automatic replies in “${insideQuotes(name)}”. ${what} Please check who can read these replies and sign again to continue.`
      : `Nothing was posted in “${insideQuotes(name)}”, as it is not as it was when the message was written. ${what} Look at the draft again before you send it.`,
    labels: {
      ...{ spaces: [a.space], private: true, untrusted: true },
      privateSources: [sourceRef(a.id, conversation)],
    },
  });
}
