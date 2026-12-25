import type { ThreadAnswer } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { primaryOf, spacesOf } from '../policy/settings.ts';
import type { Tx } from '../store/index.ts';
import { titleInShort } from '../vault/short.ts';
import { threadRecord } from './records.ts';

/** As long as a client may send one. */
const LONGEST_TITLE = 200;

/** A new talk with a bot, in a space that the bot may use. `isCut`: its title was too long. */
export function openThread(
  t: Tx,
  h: Host,
  { bot, space, title = '' }: { bot: string; space: string; title?: string },
): { thread: ThreadAnswer['thread']; isCut: boolean } {
  h.optional('roster')?.require(t, bot, space);
  const id = idMaker(h.clock)('thr');
  const labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
  const short = titleInShort(title, LONGEST_TITLE);
  t.prepare(
    `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
     VALUES (?, ?, ?, ?, 1, ?, '[]', ?)`,
  ).run([id, bot, space, t.clean(short), JSON.stringify(labels), h.clock.now()]);
  const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([id]) ?? {});
  t.append({ type: 'thread.created', threadId: id, payload: { thread } });
  return { thread, isCut: short !== title };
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
