import type { CardRecord, MessageBlock } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { ownerStopped } from '../../engine/links.ts';
import { isGuest } from '../../store/guests.ts';
import { type SqlDriver, cardRecord } from '../../store/index.ts';
import { readRow } from '../../computers/rows.ts';
import type { AttentionItem, PushMessage } from './types.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
export type NameOf = (bot: string) => string;

/** Of the words on a lock screen: enough to know what it is about. The rest is read in the app. */
const MOST = 400;
export const APP = 'Xinu Bot';
/** The line of every notice that says no more (S2). The app has the same words. */
export const GENERIC = 'Open the app to see it';

export const cut = (words: string, most = MOST): string => {
  const line = words.replace(/\s+/g, ' ').trim();
  const signs = [...line];
  return signs.length <= most ? line : `${signs.slice(0, most - 1).join('')}…`;
};

const firstText = (blocks: MessageBlock[]): string =>
  blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).find((x) => x.trim() !== '') ?? '';

/** The end of what a card asks, or null for one without. */
export function endOf(card: CardRecord): number | null {
  if (card.kind === 'approval') return card.body.expiresAt;
  return card.kind === 'challenge' ? card.body.pinnedUntil : null;
}

/**
 * The id under which a phone shows a card. A reminder stands under its firing, as the phone may have set the same one
 * itself, and then the later takes the place of the earlier. A firing's own id can be longer than the 64 bytes that
 * Apple takes; the app makes this one in the same way.
 */
export const noticeOf = (card: CardRecord): string =>
  card.kind === 'reminder' ? noticeOfFiring(card.body.firingId) : card.id;
export const noticeOfFiring = (firingId: string): string => `rem_${sha256Hex(firingId).slice(0, 32)}`;

/** Beside what a tap opens it names the firing, so that the notice itself can be answered. */
function linkOf(card: CardRecord): string {
  const link = `xinubot://thread/${card.threadId}/card/${card.id}`;
  if (card.kind !== 'reminder') return link;
  const { bot, slug, firingId } = card.body;
  return `${link}?reminder=${bot}/${slug}&firing=${encodeURIComponent(firingId)}`;
}

function ofCard(card: CardRecord, name: string): Pick<PushMessage, 'title' | 'body'> {
  // Of every other kind it is enough that it is there.
  // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
  switch (card.kind) {
    case 'approval':
      return { title: `${name} asks for your OK`, body: card.body.summary };
    case 'question':
      return { title: `${name} has a question`, body: card.body.prompt };
    case 'draft':
      return { title: `${name} wrote a draft for you`, body: card.body.text };
    case 'challenge':
      return { title: `${name} needs a hand`, body: `${card.body.site} wants to see that you are there.` };
    case 'sign_in':
      return { title: `${name} needs you to sign in again`, body: 'An account is no longer signed in.' };
    case 'screen_help':
      return { title: `${name} needs you at its computer`, body: card.body.question };
    case 'notice':
      return { title: APP, body: card.body.text };
    case 'files':
      return { title: `${name} found files for you`, body: 'Which one is it?' };
    case 'reminder':
      return { title: 'A reminder', body: card.body.text };
    // Of work that began by itself, when code wrote what it found.
    case 'text':
      return { title: name, body: card.body.markdown };
    case 'digest':
      return { title: name, body: card.body.title };
    default:
      return { title: name, body: GENERIC };
  }
}

/** What a push would say about its subject as it is now; null when there is nothing left to tell. */
export function messageOf(r: Reader, subject: string, nameOf: NameOf): PushMessage | null {
  const [what = '', id = '', how = ''] = subject.split(':');
  if (what === 'card') {
    const row = r.prepare('SELECT * FROM cards WHERE id = ?').get([id]);
    if (row === undefined || row['state'] !== 'open') return null;
    const card = cardRecord(row);
    const { title, body } = ofCard(card, nameOf(botOf(r, card.threadId)));
    const actionId = card.kind === 'approval' ? card.body.actionId : undefined;
    return {
      ...{ kind: card.kind, title: cut(title, 80), body: cut(body), cardId: card.id },
      url: linkOf(card),
      ...(actionId === undefined ? {} : { actionId }),
    };
  }
  if (what === 'run') {
    const row = r
      .prepare(
        `SELECT m.blocks, r.thread_id, r.bot, r.state, r.source, r.link, r.link_step, p.thread_id AS talk
         FROM runs r LEFT JOIN runs p ON p.id = r.parent_id LEFT JOIN messages m
           ON m.run_id = r.id AND m.role = 'bot' WHERE r.id = ? ORDER BY m.rowid DESC LIMIT 1`,
      )
      .get([id]);
    if (row === undefined) return null;
    const blocks = row['blocks'];
    const said = typeof blocks === 'string' ? firstText(JSON.parse(blocks) as MessageBlock[]) : '';
    const called = isGuest({ link: String(row['link']), linkStep: String(row['link_step']) });
    const whatElse = row['state'] === 'succeeded' ? 'It is done.' : 'It stopped before it was done.';
    return {
      ...{
        kind: called || row['source'] === 'owner' ? 'answer' : 'result',
        title: cut(nameOf(String(row['bot'])), 80),
        body: cut(said === '' ? whatElse : said),
      },
      url: `xinubot://thread/${String(row[called ? 'talk' : 'thread_id'])}`,
    };
  }
  if (what === 'computer') {
    const row = readRow(r, id);
    if (row?.barred !== true) return null;
    const bot = row.bot === undefined ? null : nameOf(row.bot);
    return {
      ...{ kind: 'hand_back', url: `xinubot://computer/${id}` },
      title: cut(bot === null ? `Hand back ${row.name}?` : `Hand back to ${bot}?`, 80),
      body: 'You had control of its computer. It waits until you give it back.',
    };
  }
  const device = r.prepare('SELECT name, kind FROM devices WHERE id = ?').get([id]);
  if (device === undefined) return null;
  const name = cut(String(device['name']), 60);
  return {
    ...{ kind: 'device', title: APP, url: `xinubot://device/${id}` },
    body:
      how === 'enrolled'
        ? `“${name}” can now use Xinu Bot. If this was not you, open the app and remove it.`
        : `“${name}” was removed and can no longer use Xinu Bot.`,
  };
}

const botOf = (r: Reader, threadId: string): string =>
  String(r.prepare('SELECT bot FROM threads WHERE id = ?').get([threadId])?.['bot'] ?? '');

/** The facts of a card on which it is decided whether it speaks: ids and kinds, and no word of it. */
export function itemOfCard(r: Reader, card: CardRecord): AttentionItem {
  const row = r.prepare('SELECT bot, space FROM threads WHERE id = ?').get([card.threadId]);
  const run =
    card.runId === undefined
      ? undefined
      : r.prepare('SELECT source, state, state_reason AS reason FROM runs WHERE id = ?').get([card.runId]);
  // Code says what an automation found on a card without a run. A reminder and a notice are more than that.
  const isResult =
    card.runId === undefined &&
    card.kind !== 'reminder' &&
    card.kind !== 'notice' &&
    r.prepare('SELECT 1 AS n FROM deliveries WHERE card_id = ?').get([card.id]) !== undefined;
  // Found files are a question only when the run waits for one of them. Else they are there to look at, like a file.
  const kind = card.kind === 'files' && card.body.waits !== true ? 'file' : card.kind;
  const isStopped =
    card.kind === 'notice' &&
    run !== undefined &&
    ownerStopped({ state: run['state'], reason: run['reason'] });
  return {
    ...{ id: card.id, kind: isResult ? 'result' : kind, subject: `card:${card.id}` },
    ...{
      bot: row === undefined ? null : String(row['bot']),
      space: row === undefined ? null : String(row['space']),
    },
    ...(card.kind === 'notice' ? { class: card.body.code } : {}),
    ...(isStopped ? { isStopped } : {}),
    // An approval is asked for by the engine whoever began the run; the rest waits for the owner when they began it.
    asked: card.kind === 'approval' || run?.['source'] === 'owner',
  };
}
