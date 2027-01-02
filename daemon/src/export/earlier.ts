import type { OldMessage } from '../bots/import/chats/recognise.ts';
import type { Reader } from '../engine/rows.ts';
import { SEEN } from '../memory/old-chats.ts';
import type { Finder } from '../memory/purge/texts.ts';
import type { Names } from './names.ts';

export interface EarlierChat {
  title: string;
  path: string;
  at: number | null;
  messages: number;
  read(): OldMessage[];
}

/** R-518. The key of the conversation stays here. Only the words of the two speakers and their dates go out. */
export function earlierChatsOf(
  r: Reader,
  space: string,
  names: Names,
  forgotten: Finder,
): { chats: EarlierChat[]; skipped: number } {
  const chats = r
    .prepare(
      'SELECT chat, count(*) AS n FROM imported_chats WHERE space = ? GROUP BY chat ORDER BY min(created_at), chat',
    )
    .all([space]);
  const lines = r.prepare(
    `SELECT x.speaker, x.said_at, x.text FROM imported_chats x
     WHERE x.space = ? AND x.chat = ? AND ${SEEN} ORDER BY x.position`,
  );
  const read = (chat: string): OldMessage[] =>
    lines.all([space, chat]).flatMap((x): OldMessage[] => {
      const text = String(x['text']);
      if (forgotten(text) !== null) return [];
      const at = x['said_at'];
      return [
        {
          who: x['speaker'] === 'owner' ? 'owner' : 'assistant',
          text,
          at: typeof at === 'number' ? at : null,
        },
      ];
    });
  const kept: EarlierChat[] = [];
  let skipped = 0;
  for (const row of chats) {
    const chat = String(row['chat']);
    const messages = read(chat);
    skipped += Number(row['n']) - messages.length;
    const first = messages[0];
    if (first === undefined) continue;
    const name = `Chat ${kept.length + 1}`;
    const words = first.text.trim().replace(/\s+/g, ' ');
    const title = words.replace(/^(.{72}).+$/u, '$1…') || name;
    kept.push({
      ...{ title, path: names.take('Earlier Chats/', name, '.html'), at: first.at },
      ...{ messages: messages.length, read: () => read(chat) },
    });
  }
  return { chats: kept, skipped };
}

/** The separate array in data.json, one conversation at a time as for the chats here. */
export function* earlierData(chats: readonly EarlierChat[]): Generator<string> {
  yield '[';
  for (const [i, chat] of chats.entries()) {
    if (i > 0) yield ',';
    yield JSON.stringify({ title: chat.title, at: chat.at, page: chat.path, messages: chat.read() });
  }
  yield ']';
}
