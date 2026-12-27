import type { ThreadAnswer } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { primaryOf, spacesOf } from '../policy/settings.ts';
import type { Tx } from '../store/index.ts';
import { labelsBy } from '../runtime/forked.ts';
import { titleInShort } from '../vault/short.ts';
import { goesOnThere } from '../voices/reply-to.ts';
import { Visibility, hidden } from './private.ts';
import { threadRecord } from './records.ts';

/** As long as a client may send one. */
const LONGEST_TITLE = 200;

/**
 * A new talk with a bot, in a space that the bot may use. `isCut`: its title was too long. `privateTo`: the one device that
 * sees it, for a talk that begins from something that only this one sees.
 */
export function openThread(
  t: Tx,
  h: Host,
  {
    bot,
    space,
    title,
    from,
    privateTo,
  }: { bot: string; space: string; title?: string; from?: Origin; privateTo?: string },
): { thread: ThreadAnswer['thread']; isCut: boolean } {
  h.optional('roster')?.require(t, bot, space);
  if (from !== undefined && (from.bot !== bot || from.space !== space))
    throw new XinuError('invalid_argument', 'a talk goes on with the same bot in the same space');
  const id = idMaker(h.clock)('thr');
  const labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
  const named = title ?? from?.title ?? '';
  const short = titleInShort(named, LONGEST_TITLE);
  t.prepare(
    `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, forked_from,
       forked_message, forked_seq, created_at)
     VALUES (?, ?, ?, ?, 1, ?, '[]', ?, ?, ?, ?, ?)`,
  ).run([
    ...[id, bot, space, t.clean(short, from?.threadId ?? null), JSON.stringify(labels)],
    // What only one device may see stays with it, however it goes on.
    ...[
      from?.privateTo ?? privateTo ?? null,
      from?.threadId ?? null,
      from?.messageId ?? null,
      from?.seq ?? null,
    ],
    h.clock.now(),
  ]);
  goesOnThere(t, id, from?.threadId ?? null, h.clock.now());
  if (from !== undefined) {
    const store = h.port('labels');
    store.inherit(t, id, from.threadId);
    store.startSession(t, id, labelsBy(t, from));
  }
  const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([id]) ?? {});
  t.append({ type: 'thread.created', threadId: id, payload: { thread } });
  return { thread, isCut: short !== named };
}

/** The message that a new talk goes on from, with what the new one takes over from its talk. */
export interface Origin {
  messageId: string;
  threadId: string;
  seq: number;
  at: number;
  bot: string;
  space: string;
  title: string;
  privateTo: string | null;
}

/**
 * What the owner or a bot said in a talk that this device sees. A message that no bot has read yet is no place to go on
 * from: the owner would see it above the new talk, and the bot there would not know of it.
 */
export function originAt(t: Tx, messageId: string, deviceId: string): Origin {
  const m = t
    .prepare(
      `SELECT m.role, m.run_id, m.thread_id, t.bot, t.space, t.title, t.private_to FROM messages m
         JOIN threads t ON t.id = m.thread_id
       WHERE m.id = ? AND m.role IN ('owner', 'bot') AND json_array_length(m.blocks) > 0`,
    )
    .get([messageId]);
  if (m === undefined || !new Visibility(t, deviceId).thread(String(m['thread_id'])))
    return hidden('message');
  if (m['run_id'] === null)
    throw new XinuError('conflict', 'This message has not been read yet. Wait a moment and try again.');
  const threadId = String(m['thread_id']);
  const e = t
    .prepare(
      `SELECT seq, at FROM events WHERE thread_id = ? AND type = 'message.created'
         AND json_extract(payload, '$.message.id') = ? ORDER BY seq DESC LIMIT 1`,
    )
    .get([threadId, messageId]);
  if (e === undefined) return hidden('message');
  return {
    ...{ messageId, threadId, seq: Number(e['seq']), at: Number(e['at']) },
    ...{ bot: String(m['bot']), space: String(m['space']), title: String(m['title']) },
    privateTo: typeof m['private_to'] === 'string' ? m['private_to'] : null,
  };
}

/** The first talk with the primary bot, for a card that cannot wait until the owner opens one. False: no bot can have it. */
export function openFirst(t: Tx, h: Host): boolean {
  const bot = primaryOf(t);
  const spaces = spacesOf(t, bot);
  const space = spaces.find((s) => s === 'personal') ?? spaces[0];
  if (space === undefined) return false;
  try {
    openThread(t, h, { bot, space });
    return true;
  } catch (e) {
    if (e instanceof XinuError) return false;
    throw e;
  }
}
