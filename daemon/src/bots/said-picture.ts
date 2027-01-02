import type { CardRecord, MessageBlock } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { type Reader, meta } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { DrawnPhoto } from '../pictures/desk.ts';
import { openTo, workOf } from '../memory/pass/own-messages.ts';
import { type OwnersRun, isFromCommandLine, ownersRun, signedFor } from '../policy/owners-run.ts';
import type { Clock } from '../ports.ts';
import { SWEEP_AGE_MS } from '../store/blobs.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { isPictureFile } from '../tools/files/kinds.ts';
import { readBot, withPicture } from './bot-file.ts';
import type { Edits } from './edits.ts';
import { changesOf, setMeta } from './home-log.ts';
import type { Home } from './home-repo.ts';
import { notePreview, noteSmall } from './picture-refs.ts';
import type { Bot } from './roster.ts';

/** The code of the line under the answer that says whose picture has changed, with "Undo". */
export const BOT_PICTURE = 'bot_picture';
const changeOf = (cardId: string): string => `bot_picture_notice:${cardId}`;

/** Which picture: one that the owner sent, one that a bot made in this chat, or the look that stood before this one. */
export type PictureFrom = 'sent' | 'made' | 'before';
export interface Wish {
  bot: Bot;
  threadId: string;
  runId: string;
  from: PictureFrom;
  /** Which of several that the owner sent, from 1. */
  which?: number;
  /** Back to the drawn face. */
  isRemoval: boolean;
}
export interface SaidPictureParts {
  store: () => Store;
  blobs: () => BlobStore;
  clock: Clock;
  repo: Home;
  edits: Edits;
  draw: (blob: string) => Promise<DrawnPhoto>;
}

/**
 * The pictures of the newest message of the owner in this talk that has any, from the last day. What was for one model
 * alone that never answered is not looked at (R-736).
 */
function sentPictures(
  r: Reader,
  { threadId, runId }: Pick<Wish, 'threadId' | 'runId'>,
  now: number,
): string[] {
  const rows = r
    .prepare(
      `SELECT m.id, m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id = ? AND m.role = 'owner' AND d.is_owners = 1 AND m.created_at > ?
         AND EXISTS (SELECT 1 FROM json_each(m.blocks) WHERE value ->> 'type' = 'attachment')
       ORDER BY m.n DESC LIMIT 20`,
    )
    .all([threadId, now - SWEEP_AGE_MS]);
  const open = openTo(
    r,
    workOf(r, runId),
    rows.map((m) => String(m['id'])),
  );
  for (const row of rows) {
    if (!open.has(String(row['id']))) continue;
    const found = (JSON.parse(String(row['blocks'])) as MessageBlock[]).flatMap((b) =>
      b.type === 'attachment' && isPictureFile(b.name, b.mediaType) && b.lost !== true ? [b.blob] : [],
    );
    if (found.length > 0) return found;
  }
  return [];
}
function chosen(r: Reader, w: Pick<Wish, 'threadId' | 'runId' | 'which'>, now: number): string {
  const { which } = w;
  const all = sentPictures(r, w, now);
  if (all.length === 0) throw new XinuError('not_found', 'the owner has sent no picture in this chat today');
  if (all.length > 1 && which === undefined)
    throw new XinuError('invalid_argument', `there are ${all.length} pictures: say which one`, {
      field: 'which',
    });
  const blob = all[(which ?? 1) - 1];
  if (blob === undefined) throw new XinuError('not_found', 'there is no such picture', { field: 'which' });
  return blob;
}
/** The newest picture that a bot has put on a card in one of these chats. */
function madeHere(r: Reader, threads: readonly string[]): string {
  const made = r
    .prepare(
      `SELECT body ->> 'blob' AS blob, body ->> 'name' AS name FROM cards
       WHERE kind = 'file' AND created_by = 'bot' AND thread_id IN (SELECT value FROM json_each(?))
         AND body ->> 'lost' IS NULL ORDER BY rowid DESC`,
    )
    .all([JSON.stringify(threads)])
    .find((row) => isPictureFile(String(row['name']), 'application/octet-stream'));
  if (made === undefined) throw new XinuError('not_found', 'no picture was made in this chat');
  return String(made['blob']);
}
/** So many changes of the file are looked through for the look before this one. */
const MOST_CHANGES = 200;
/** The picture that stood before the one of today. Null: the drawn face. */
function pictureBefore(r: Reader, repo: Home, path: string): string | null {
  const pictureIn = (text: string | null | undefined): string | null =>
    text == null ? null : (readBot(text).file.look?.picture ?? null);
  const now = pictureIn(repo.view(r)?.read(path));
  for (const { commit } of changesOf(r, path, MOST_CHANGES)) {
    const text = repo.sides(r, commit).before?.read(path);
    if (text == null) break;
    const before = pictureIn(text);
    if (before === now) continue;
    if (before !== null && r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([before]) === undefined)
      throw new XinuError('not_found', 'the picture before this one is not kept any more');
    return before;
  }
  throw new XinuError('not_found', 'it has had no other look before');
}

/** What the picture is made of: a file that is still to be drawn, or a picture that is there as it was, or none. */
type Source = { draw: string } | { ready: string | null };
function sourceOf(r: Reader, o: SaidPictureParts, w: Wish, at: OwnersRun): Source {
  if (w.isRemoval) return { ready: null };
  if (w.from === 'before') return { ready: pictureBefore(r, o.repo, fileOf(w)) };
  if (w.from === 'made') return { draw: madeHere(r, [w.threadId, at.threadId]) };
  return { draw: chosen(r, { ...w, threadId: at.threadId }, o.clock.now()) };
}
const fileOf = ({ bot }: Wish): string => `bots/${bot.slug}/BOT.yaml`;
function lineOf({ bot, from }: Wish, isDrawnFace: boolean): string {
  const name = bot.file?.name ?? bot.slug;
  if (isDrawnFace) return `${name} has its drawn face again.`;
  if (from === 'before') return `${name} has its picture from before again.`;
  return from === 'made' ? `${name} has a new picture.` : `${name} has your picture now.`;
}

/** How an automation names this, when the owner signs one that changes a picture. */
const OPERATION = 'bot_admin.set_picture';
/** A message of the owner that this work has read, or a signed automation that is about just this. */
const orderOf = (r: Reader, runId: string): OwnersRun | null =>
  ownersRun(r, runId) ?? signedFor(r, runId, OPERATION);

/** Nothing changed. `in_app`: they wrote on the command line, where anybody could have, so they do it in the app. */
export type Unchanged = 'nobody_said' | 'in_app';

/**
 * Where the owner has said it, the picture is changed as if they had chosen it on the page of the bot, with one line and
 * "Undo". In any other work nothing changes, and nobody is asked.
 */
export async function changeAsSaid(
  o: SaidPictureParts,
  w: Wish,
): Promise<{ commit: string } | { unchanged: Unchanged }> {
  const { store, blobs, clock } = o;
  const no = (r: Reader): { unchanged: Unchanged } => ({
    unchanged: isFromCommandLine(r, w.runId) ? 'in_app' : 'nobody_said',
  });
  const source = store().readTx((r) => {
    const at = orderOf(r, w.runId);
    return at === null ? no(r) : sourceOf(r, o, w, at);
  });
  if ('unchanged' in source) return source;
  const drawn = 'draw' in source ? await o.draw(source.draw) : null;
  const picture = 'draw' in source ? (drawn?.sha256 ?? null) : source.ready;
  return store().tx((t) => {
    // It took a while, and a device can be gone by then.
    const at = orderOf(t, w.runId);
    if (at === null) return no(t);
    const { deviceId } = at;
    const now = clock.now();
    if (picture !== null) notePreview(t, deviceId, picture, now);
    if (drawn?.small !== undefined) noteSmall(t, blobs(), drawn.sha256, drawn.small, now);
    const path = fileOf(w);
    const text = o.repo.view(t)?.read(path);
    if (text == null) throw new XinuError('not_found', 'there is no such bot');
    const wanted = withPicture(text, picture);
    if (wanted === text)
      throw new XinuError('conflict', 'it looks like that already', { reason: 'unchanged' });
    const { commit, changeId } = o.edits.apply(t, {
      ...{ verb: 'edit', files: [{ path, text: wanted }], origin: 'owner' },
      actor: { kind: 'owner', deviceId },
    });
    if (commit === undefined || changeId === undefined)
      throw new XinuError('conflict', 'it looks like that already', { reason: 'unchanged' });
    const card = putNotice(t, {
      ...{ code: BOT_PICTURE, actions: ['undo', 'ack'], threadId: at.threadId, runId: w.runId },
      text: lineOf(w, picture === null),
    });
    if (card !== null) setMeta(t, changeOf(card), changeId, now);
    return { commit };
  });
}

/** The tap on "Undo". */
export function takeBack(t: Tx, card: CardRecord, revert: (changeId: string) => unknown): void {
  const changeId = meta(t, changeOf(card.id));
  if (changeId === null) throw new XinuError('unsupported', 'there is nothing to undo');
  revert(changeId);
  setMeta(t, changeOf(card.id), null, 0);
}

/** Of cards that are settled or gone. */
export function forgetNotices(t: Tx): void {
  t.prepare(
    `DELETE FROM meta WHERE key GLOB 'bot_picture_notice:*' AND NOT EXISTS (
       SELECT 1 FROM cards WHERE id = substr(meta.key, length('bot_picture_notice:') + 1) AND state = 'open')`,
  ).run();
}
