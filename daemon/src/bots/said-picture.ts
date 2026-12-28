import type { CardRecord, MessageBlock } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { type Reader, meta } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { DrawnPhoto } from '../pictures/desk.ts';
import type { Clock } from '../ports.ts';
import { ownVoiceIn } from '../runtime/input.ts';
import { SWEEP_AGE_MS } from '../store/blobs.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { isPictureFile } from '../tools/files/kinds.ts';
import { withPicture } from './bot-file.ts';
import type { Edits } from './edits.ts';
import { setMeta } from './home-log.ts';
import type { Home } from './home-repo.ts';
import { notePreview, noteSmall } from './picture-refs.ts';
import type { Bot } from './roster.ts';

/** The code of the line under the answer that says whose picture has changed, with "Undo". */
export const BOT_PICTURE = 'bot_picture';
const changeOf = (cardId: string): string => `bot_picture_notice:${cardId}`;

/** The device on which they said it. A command line and a device in question have no such voice. */
interface Order {
  deviceId: string;
}
export interface Wish {
  bot: Bot;
  /** The bot that was told so. */
  by: string;
  threadId: string;
  runId: string;
  /** Which of several pictures, from 1. */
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

const word = (list: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${list})(?![\\p{L}\\p{N}])`, 'iu');
/** English, and the languages that the other lists of words here know. */
const PICTURE = word(
  'pictures?|photos?|pics?|images?|selfie|portrait|avatar|face|bild|fotos?|gesicht|profilbild|imagen|retrato|cara|visage|immagine|faccia|viso|imagem|rosto|afbeelding|gezicht',
);
const THIS = word(
  'this|that|it|dies(?:e[sr]?)?|das|es|est[aeo]|ça|cel(?:a|ui|le)|quest[ao]|ist?o|dit|dat|deze',
);
/** Of an order, and of "This is Poppy's new face". A question about a picture has none of them. */
const USE = word(
  'use|set|make|take|give|put|change|want|should|new|nimm|nutze|verwende|setze?|gib|mach|soll|neue[sr]?|usa|utiliza|pon|ponle|cambia|quiero|nuev[ao]|utilise|mets|change|veux|nouve(?:au|lle)|metti|imposta|voglio|nuov[ao]|coloca|muda|quero|nov[ao]|gebruik|zet|geef|wil|nieuwe?',
);
const NOT = word("not|never|don['’]?t|nicht|kein(?:e|en|em)?|niemals|nunca|jamais|n[ãa]o|non|niet|geen");
const YOU = word(
  'you|your|yours|yourself|du|dir|dich|dein(?:e|en|em|er)?|tu|tus|te|ti|ton|ta|toi|tuo|tua|seu|sua|voc[eê]|jij|jou|jouw|je',
);
const nameIn = (text: string, { slug, file }: Bot): boolean =>
  [slug, file?.name ?? slug].some((name) => word(RegExp.escape(name)).test(text));

/**
 * Whether these words of the owner order it. They name the bot, or speak to it, and say that something is to be its picture.
 * A bot that a page or a picture has talked into calling the tool finds no such words.
 */
export function ordersPicture(text: string, w: Pick<Wish, 'bot' | 'by' | 'isRemoval'>): boolean {
  const isMeant = nameIn(text, w.bot) || (w.bot.slug === w.by && YOU.test(text));
  if (w.isRemoval) return isMeant && PICTURE.test(text);
  return isMeant && !NOT.test(text) && USE.test(text) && (PICTURE.test(text) || THIS.test(text));
}

function orderOf(r: Reader, w: Wish): Order {
  const said = ownVoiceIn(r, w.runId).findLast(({ text }) => ordersPicture(text, w));
  if (said !== undefined) return { deviceId: said.deviceId };
  const name = w.bot.file?.name ?? w.bot.slug;
  throw new XinuError(
    'policy_blocked',
    `only the owner chooses the picture of a bot. They can say "${w.isRemoval ? `Remove ${name}'s picture` : `Use this picture for ${name}`}", or tap the picture on its page`,
  );
}

/** The pictures of the newest message of the owner in this talk that has any, from the last day. */
function sentPictures(r: Reader, threadId: string, now: number): string[] {
  const rows = r
    .prepare(
      `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id = ? AND m.role = 'owner' AND d.is_owners = 1 AND m.created_at > ?
         AND EXISTS (SELECT 1 FROM json_each(m.blocks) WHERE value ->> 'type' = 'attachment')
       ORDER BY m.n DESC LIMIT 20`,
    )
    .all([threadId, now - SWEEP_AGE_MS]);
  for (const row of rows) {
    const found = (JSON.parse(String(row['blocks'])) as MessageBlock[]).flatMap((b) =>
      b.type === 'attachment' && isPictureFile(b.name, b.mediaType) && b.lost !== true ? [b.blob] : [],
    );
    if (found.length > 0) return found;
  }
  return [];
}
function chosen(r: Reader, w: Wish, now: number): string {
  const all = sentPictures(r, w.threadId, now);
  if (all.length === 0)
    throw new XinuError('not_found', 'the owner has sent no picture in this chat today: ask for one');
  if (all.length > 1 && w.which === undefined)
    throw new XinuError('invalid_argument', `there are ${all.length} pictures: say which one`, {
      field: 'which',
    });
  const blob = all[(w.which ?? 1) - 1];
  if (blob === undefined) throw new XinuError('not_found', 'there is no such picture', { field: 'which' });
  return blob;
}

/** What the owner said, done: as if they had chosen the picture on the page of the bot, with one line and "Undo". */
export async function changeAsSaid(o: SaidPictureParts, w: Wish): Promise<{ commit: string }> {
  const { store, blobs, clock } = o;
  const blob = store().readTx((r) => {
    orderOf(r, w);
    return w.isRemoval ? null : chosen(r, w, clock.now());
  });
  const drawn = blob === null ? null : await o.draw(blob);
  return store().tx((t) => {
    // It took a while, and a device can be gone by then.
    const { deviceId } = orderOf(t, w);
    const now = clock.now();
    if (drawn !== null) {
      notePreview(t, deviceId, drawn.sha256, now);
      if (drawn.small !== undefined) noteSmall(t, blobs(), drawn.sha256, drawn.small, now);
    }
    const path = `bots/${w.bot.slug}/BOT.yaml`;
    const text = o.repo.view(t)?.read(path);
    if (text == null) throw new XinuError('not_found', 'there is no such bot');
    const wanted = withPicture(text, drawn?.sha256 ?? null);
    if (wanted === text)
      throw new XinuError('conflict', 'it looks like that already', { reason: 'unchanged' });
    const { commit, changeId } = o.edits.apply(t, {
      ...{ verb: 'edit', files: [{ path, text: wanted }], origin: 'owner' },
      actor: { kind: 'owner', deviceId },
    });
    if (commit === undefined || changeId === undefined)
      throw new XinuError('conflict', 'it looks like that already', { reason: 'unchanged' });
    const name = w.bot.file?.name ?? w.bot.slug;
    const card = putNotice(t, {
      ...{ code: BOT_PICTURE, actions: ['undo', 'ack'], threadId: w.threadId, runId: w.runId },
      text: drawn === null ? `${name} has its drawn face again.` : `${name} has your picture now.`,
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
