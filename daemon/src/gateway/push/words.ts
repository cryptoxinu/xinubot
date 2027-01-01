import type { BotRecord, CallCard, CardRecord, MessageBlock, NoticedKind } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { beganAll, ownerStopped } from '../../engine/links.ts';
import { findOfCard } from '../../finders/rows.ts';
import { areWorthHearing } from '../../finders/together.ts';
import { NOTIFY } from '../../finders/worth.ts';
import { isGuest } from '../../store/guests.ts';
import { type SqlDriver, cardRecord } from '../../store/index.ts';
import { readRow } from '../../computers/rows.ts';
import { WHO_WRITES, askedAs, isWhoWrites } from '../asked.ts';
import type { Visibility } from '../private.ts';
import { HOLDS_UP } from './gate.ts';
import type { AttentionItem, PushMessage } from './types.ts';
import { WHILE_CLOSED } from '../../policy/closed-app.ts';
import { CALL_WAITS } from './gate.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
type FindBot = (slug: string) => BotRecord | undefined;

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

/** The app has only done and needs poses. Omit the picture when neither fits. */
function faceOf(bot: BotRecord | undefined, showPicture = true): Pick<PushMessage, 'bot' | 'picture'> {
  if (bot === undefined) return {};
  // A phone draws it at 38 points, and an extension has little room and time.
  const picture = showPicture ? (bot.look?.small ?? bot.look?.picture) : undefined;
  return { bot: bot.slug, ...(picture === undefined ? {} : { picture }) };
}

/** What a notice says of each kind, and no more (S2). */
const NOTICED: Readonly<Record<NoticedKind, string>> = {
  promise: 'Something you said you would do',
  waits_for_you: 'Somebody waits for your answer',
  no_answer: 'A question of yours has no answer yet',
  bill: 'A bill is due soon',
  renewal: 'Something renews soon',
  delivery: 'A parcel is on its way',
  birthday: 'A birthday',
  expiry: 'Something runs out soon',
  conflict: 'Two things are at the same time',
  meeting: 'A meeting begins soon',
  change: 'Your calendar changed',
  repeat: 'A routine you can set up',
  travel: 'Time to leave soon',
  prepare: 'Ready for you to review',
};

function ofCard(
  card: CardRecord,
  bot: BotRecord | undefined,
): Pick<PushMessage, 'title' | 'body' | 'bot' | 'picture'> {
  const name = bot?.name ?? APP;
  const named = (title: string, body: string) => ({ title, body, ...faceOf(bot) });
  // Of every other kind it is enough that it is there.
  // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
  switch (card.kind) {
    case 'approval':
      return named(`${name} asks for your OK`, card.body.summary);
    case 'question':
      return named(`${name} has a question`, card.body.prompt);
    case 'call':
      return card.body.step === 'number'
        ? named(`${name} needs your number`, `Then it can call ${card.body.business} for you.`)
        : named(
            `${name} wants to call ${card.body.business}`,
            'Read what it says and may agree to, and sign it.',
          );
    case 'secret_form':
      if (card.body.keeps === true) return named(`${name} needs a key from you`, card.body.why);
      if (card.body.once !== undefined) return named(`${name} needs you to sign in`, card.body.why);
      return named(`${name} asks for something for your vault`, card.body.why);
    case 'draft':
      // Why it did not go by itself comes first, as a long text would push it off the line.
      return named(`${name} wrote a draft for you`, [card.body.notSent, card.body.text].join(' '));
    case 'challenge':
      return named(`${name} needs a hand`, `${card.body.site} wants to see that you are there.`);
    case 'sign_in':
      return named(`${name} needs you to sign in again`, 'An account is no longer signed in.');
    case 'screen_help':
      return named(`${name} needs you at its computer`, card.body.question);
    // The name of the file may be what has to go, so it is read in the app alone.
    case 'redact_review':
      return named(`${name} asks what to black out`, 'Look at the places. Nothing is made before your yes.');
    case 'file_handoff':
      return named(`${name} has a file for you`, 'Work on it in your own app and give it back.');
    case 'notice':
      return { title: APP, body: card.body.text };
    case 'files':
      return named(`${name} found files for you`, 'Which one is it?');
    case 'reminder':
      return { title: 'A reminder', body: card.body.text };
    // Of work that began by itself, when code wrote what it found.
    case 'text':
      return named(name, card.body.markdown);
    case 'digest':
      return named(name, card.body.title);
    // A lock screen names nobody and no amount: the kind is enough to know whether to look.
    case 'find':
      return named(`${name} noticed something`, NOTICED[card.body.kind]);
    default:
      return { title: name, body: GENERIC };
  }
}

/** What a push would say about its subject as it is now; null when there is nothing left to tell. */
export function messageOf(
  r: Reader,
  subject: string,
  visible: Visibility,
  find: FindBot,
): PushMessage | null {
  const [what = '', id = '', how = ''] = subject.split(':');
  if (what === 'card') {
    const row = r.prepare('SELECT * FROM cards WHERE id = ?').get([id]);
    if (row === undefined || row['state'] !== 'open') return null;
    const card = cardRecord(row);
    if (!visible.card(card)) return null;
    if (card.kind === 'files' && !card.body.candidates.length) return null;
    // A call that the owner has ordered whole goes by itself in this moment.
    if (card.kind === 'call' && card.body.step !== how) return null;
    const { title, body, ...face } = ofCard(card, botOf(r, card, find));
    const actionId = card.kind === 'approval' ? card.body.actionId : undefined;
    return {
      ...{ kind: askedKind(r, card) ?? card.kind, title: cut(title, 80), body: cut(body), cardId: card.id },
      ...face,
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
    const called = isGuest({ link: String(row['link']), linkStep: String(row['link_step']) });
    const thread = row[called ? 'talk' : 'thread_id'];
    if (typeof thread !== 'string' || !visible.thread(thread)) return null;
    if (called && !visible.thread(String(row['thread_id']))) return null;
    const blocks = row['blocks'];
    const said = typeof blocks === 'string' ? firstText(JSON.parse(blocks) as MessageBlock[]) : '';
    const bot = find(String(row['bot']));
    const succeeded = row['state'] === 'succeeded';
    const whatElse = succeeded
      ? (shownBy(r, id, visible) ?? 'It is done.')
      : 'It stopped before it was done.';
    return {
      ...{
        kind: called || row['source'] === 'owner' ? 'answer' : 'result',
        title: cut(bot?.name ?? APP, 80),
        body: cut(said === '' ? whatElse : said),
      },
      ...faceOf(bot, succeeded),
      url: `xinubot://thread/${thread}`,
    };
  }
  if (what === 'computer') {
    const row = readRow(r, id);
    if (row?.barred !== true) return null;
    const bot =
      row.bot !== undefined && row.runs.every((run) => visible.shows('runId', run))
        ? find(row.bot)
        : undefined;
    return {
      ...{ kind: 'hand_back', url: `xinubot://computer/${id}` },
      // While the owner has control, the bot is waiting.
      ...faceOf(bot, false),
      title: cut(row.bot === undefined ? `Hand back ${row.name}?` : `Hand back to ${bot?.name ?? APP}?`, 80),
      body: 'You had control of its computer. It waits until you give it back.',
    };
  }
  const device = r.prepare('SELECT name, kind FROM devices WHERE id = ?').get([id]);
  if (device === undefined) return null;
  const name = cut(insideQuotes(String(device['name'])), 60);
  return {
    ...{ kind: 'device', title: APP, url: `xinubot://device/${id}` },
    body:
      how === 'enrolled'
        ? `“${name}” can now use Xinu Bot. If this was not you, open the app and remove it.`
        : `“${name}” was removed and can no longer use Xinu Bot.`,
  };
}

/** Work that began by itself says what it found on a card, and nothing beside it. */
function shownBy(r: Reader, runId: string, visible: Visibility): string | null {
  const row = r
    .prepare(
      "SELECT * FROM cards WHERE run_id = ? AND kind IN ('text', 'digest') AND state = 'open' ORDER BY rowid DESC LIMIT 1",
    )
    .get([runId]);
  const card = row === undefined ? null : cardRecord(row);
  return card !== null && visible.card(card) ? ofCard(card, undefined).body : null;
}

function botOf(r: Reader, card: CardRecord, find: FindBot): BotRecord | undefined {
  // System notices and connection warnings may be put in any available thread.
  if (
    card.kind === 'notice' ||
    card.kind === 'reminder' ||
    (card.kind === 'sign_in' && card.body.name !== undefined)
  )
    return undefined;
  const slug = r.prepare('SELECT bot FROM threads WHERE id = ?').get([card.threadId])?.['bot'];
  if (typeof slug !== 'string') return undefined;
  if (card.runId !== undefined) {
    const run = r.prepare('SELECT bot, thread_id FROM runs WHERE id = ?').get([card.runId]);
    if (run === undefined || run['bot'] !== slug || run['thread_id'] !== card.threadId) return undefined;
  }
  return find(slug);
}

/** Of what was noticed: one that is worth it, by itself or on a card of several. */
function isWorthHearing(r: Reader, card: CardRecord): boolean {
  if (card.kind === 'find') return (findOfCard(r, card.id)?.worth ?? 0) >= NOTIFY;
  if (card.kind !== 'digest') return false;
  const at = r.prepare('SELECT created_at AS at FROM cards WHERE id = ?').get([card.id])?.['at'];
  return areWorthHearing(r, card.body.items, Number(at));
}

const asksWhileClosed = (r: Reader, actionId: string): boolean =>
  String(r.prepare('SELECT decision FROM actions WHERE id = ?').get([actionId])?.['decision']).includes(
    `"${WHILE_CLOSED}"`,
  );

/** At which of its steps the card of a call waits for the owner. Who has asked for a code is there already. */
const callWaits = ({ way, step }: CallCard): 'number' | 'sheet' | null =>
  way !== 'in' && (step === 'number' || step === 'sheet') ? step : null;
/** All that was ever told of these cards. Of a call each step that waits is told by itself. */
export const subjectsOf = (cardIds: readonly string[]): string[] =>
  cardIds.flatMap((id) => [`card:${id}`, `card:${id}:number`, `card:${id}:sheet`]);
/** A question that the notice itself can answer: who writes (R-547, point 6). Any other of code is as one of a bot. */
const askedKind = (r: Reader, card: CardRecord): string | undefined =>
  card.kind === 'question' && isWhoWrites(askedAs(r, card.id)) ? WHO_WRITES : undefined;
/** What the owner has typed on that notice stands on a card of its own on its way out, and they know of it. */
const isTheirAnswer = (r: Reader, card: CardRecord): boolean =>
  card.kind === 'draft' &&
  r
    .prepare("SELECT 1 AS n FROM drafts WHERE card_id = ? AND context ->> '$.ownAnswer.card' IS NOT NULL")
    .get([card.id]) !== undefined;

/** The facts of a card on which it is decided whether it speaks: ids and kinds, and no word of it. */
export function itemOfCard(r: Reader, card: CardRecord): AttentionItem {
  const row = r.prepare('SELECT bot, space FROM threads WHERE id = ?').get([card.threadId]);
  const run =
    card.runId === undefined
      ? undefined
      : r
          .prepare('SELECT source, root_id, state, state_reason AS reason FROM runs WHERE id = ?')
          .get([card.runId]);
  // Code says what an automation found on a card without a run. A reminder and a notice are more than that.
  const isResult =
    card.runId === undefined &&
    card.kind !== 'reminder' &&
    card.kind !== 'notice' &&
    r.prepare('SELECT 1 AS n FROM deliveries WHERE card_id = ?').get([card.id]) !== undefined;
  // Found files are a question only when the run waits for one of them. Else they are there to look at, like a file.
  const kind =
    card.kind === 'files' && card.body.waits !== true
      ? 'file'
      : isTheirAnswer(r, card)
        ? 'own_answer'
        : card.kind;
  const asked = askedKind(r, card);
  const waits = card.kind === 'call' ? callWaits(card.body) : null;
  const isStopped =
    card.kind === 'notice' &&
    run !== undefined &&
    ownerStopped({ state: run['state'], reason: run['reason'] });
  return {
    ...{ id: card.id, kind: isResult ? 'result' : kind },
    subject: waits === null ? `card:${card.id}` : `card:${card.id}:${waits}`,
    ...{
      bot: row === undefined ? null : String(row['bot']),
      space: row === undefined ? null : String(row['space']),
    },
    ...(card.kind === 'notice' ? { class: card.body.code } : asked === undefined ? {} : { class: asked }),
    ...(waits === null ? {} : { class: CALL_WAITS }),
    ...(card.kind === 'approval' && asksWhileClosed(r, card.body.actionId) ? { class: WHILE_CLOSED } : {}),
    ...(isStopped ? { isStopped } : {}),
    ...(isWorthHearing(r, card) ? { isWorthIt: true } : {}),
    // An approval is asked for by the engine whoever began the run; the rest waits for the owner when they began it, and a
    // question also when a helper asks it for their order.
    asked:
      card.kind === 'approval' ||
      run?.['source'] === 'owner' ||
      (run !== undefined &&
        HOLDS_UP.has(kind) &&
        beganAll(r, { rootId: String(run['root_id']) }).source === 'owner'),
  };
}
