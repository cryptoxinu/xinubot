import type { Labels } from '@xinu/proto';
import { ownerZone } from '../../../engine/zone.ts';
import { dayIn } from '../../../memory/dates.ts';
import { CAPS, type DocEntry, type DocSource, type Indexer } from '../../../memory/indexer.ts';
import { OLD_CHAT, SEEN } from '../../../memory/old-chats.ts';
import type { Tx } from '../../../store/index.ts';
import type { Speaker } from './recognise.ts';

/** A message as it is kept. */
export interface KeptMessage {
  chat: string;
  position: number;
  who: Speaker;
  at: number | null;
  text: string;
}

/** Short messages that stand together, from the first place to the last. */
interface Piece {
  first: number;
  last: number;
  text: string;
}

/** The most of one entry (rule 36). */
const ENTRY = 1_200;
const NAME: Readonly<Record<Speaker, string>> = { owner: 'Owner: ', assistant: 'Assistant: ' };
const LONGEST = ENTRY - NAME.assistant.length;

/** A long text in pieces, cut between two words where there are any. */
function pieces(text: string): string[] {
  const out: string[] = [];
  for (let rest = text; rest !== '';) {
    if (rest.length <= LONGEST) return [...out, rest];
    const space = rest.lastIndexOf(' ', LONGEST);
    const line = rest.lastIndexOf('\n', LONGEST);
    const cut = Math.max(space, line);
    // Never through the middle of one sign.
    const at =
      cut > LONGEST / 2 ? cut : /[\uD800-\uDBFF]/.test(rest[LONGEST - 1] ?? '') ? LONGEST - 1 : LONGEST;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  return out;
}

/**
 * Messages of one conversation, one after the other, as sources of the index: one for each day, so that each entry has
 * the day on which it was said. Short messages stand together, and a long one stands in pieces.
 */
export function sourcesOf(
  messages: readonly KeptMessage[],
  o: { space: string; zone: string },
): { source: DocSource; entries: DocEntry[] }[] {
  const labels: Labels = { spaces: [o.space], private: true, untrusted: true, privateSources: [] };
  const all: { source: DocSource; entries: DocEntry[]; day: string; size: number }[] = [];
  let open = null as Piece | null;
  const put = (first: number, last: number, text: string): void => {
    const now = all.at(-1);
    if (now === undefined) return;
    now.entries.push({ locator: `p${first}-${last}.${now.entries.length}`, title: '', text });
    now.size += text.length;
  };
  const close = (): void => {
    if (open !== null) put(open.first, open.last, open.text);
    open = null;
  };
  // Transcripts often supply just one date for every message in the file.
  let previous: number | null = null;
  let day = '';
  for (const { chat, position, who, at, text } of messages) {
    if (at !== previous) {
      day = at === null ? '' : dayIn(at, o.zone);
      previous = at;
    }
    const now = all.at(-1);
    const isFull =
      now !== undefined &&
      (now.entries.length >= CAPS.entries / 2 || now.size + text.length + ENTRY > CAPS.characters);
    if (now === undefined || now.day !== day || isFull) {
      close();
      const id = `${OLD_CHAT}${chat}.${position}`;
      all.push({ source: { id, space: o.space, labels, at: at ?? 0 }, entries: [], day, size: 0 });
    }
    const line = `${NAME[who]}${text}`;
    if (line.length > ENTRY) {
      close();
      for (const piece of pieces(text)) {
        if ((all.at(-1)?.entries.length ?? 0) >= CAPS.entries) break;
        put(position, position, `${NAME[who]}${piece}`);
      }
      continue;
    }
    if (open !== null && open.text.length + 1 + line.length <= ENTRY)
      open = { first: open.first, last: position, text: `${open.text}\n${line}` };
    else {
      close();
      open = { first: position, last: position, text: line };
    }
  }
  close();
  return all.map(({ source, entries }) => ({ source, entries }));
}

/** Takes conversations out of the index. */
export function dropFromIndex(t: Tx, chats: readonly string[]): void {
  const gone = t.prepare(
    `DELETE FROM chunks WHERE kind = 'document' AND path >= '${OLD_CHAT}' || ?1 || '.' AND path < '${OLD_CHAT}' || ?1 || '/'`,
  );
  for (const chat of chats) gone.run([chat]);
}

/** Puts one into the index as it is now, without what was forgotten of it. */
export function indexAgain(t: Tx, indexer: Pick<Indexer, 'put'>, chat: string): void {
  dropFromIndex(t, [chat]);
  const rows = t
    .prepare(`SELECT x.* FROM imported_chats x WHERE x.chat = ? AND ${SEEN} ORDER BY x.position`)
    .all([chat]);
  const [first] = rows;
  if (first === undefined) return;
  indexer.put(
    t,
    sourcesOf(
      rows.map((x) => ({
        ...{ chat, position: Number(x['position']), who: x['speaker'] as Speaker, text: String(x['text']) },
        at: typeof x['said_at'] === 'number' ? x['said_at'] : null,
      })),
      { space: String(first['space']), zone: ownerZone(t) },
    ),
  );
}

export const isIndexed = (t: Pick<Tx, 'prepare'>, chat: string): boolean =>
  t
    .prepare(
      `SELECT 1 AS n FROM chunks WHERE path >= '${OLD_CHAT}' || ?1 || '.' AND path < '${OLD_CHAT}' || ?1 || '/' LIMIT 1`,
    )
    .get([chat]) !== undefined;
