import type { MessageBlock, QuestionCard } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Span } from '../../store/moved-places.ts';
import { type Heard, heardOf, placesIn, saysNothing } from './words.ts';

/** Where words of the owner stand: in a message, or in the answer on a card. */
export interface Place extends Span {
  id: string;
}
/** One message, or an answer with the question that it is to and what that one was about. */
export interface Said extends Heard {
  id: string;
  /** The number of the message. */
  n?: number;
  question?: string;
  about?: readonly string[];
}

/** A phone or Mac of the owner. A command line is a program, and says nothing for them. */
const OWNERS = "d.kind IN ('phone', 'mac') AND d.is_owners = 1";
/** What the owner typed or spoke from this message on, the newest first. */
export const typedSince = (r: Reader, threadId: string, from: number): Said[] =>
  r
    .prepare(
      `SELECT m.id, m.n, m.blocks FROM messages m JOIN devices d ON d.id = m.device_id AND ${OWNERS}
       WHERE m.thread_id = ? AND m.n >= ? AND m.role = 'owner' AND m.origin = 'owner' ORDER BY m.n DESC`,
    )
    .all([threadId, from])
    .map((m) => ({
      ...{ id: String(m['id']), n: Number(m['n']) },
      ...heardOf(JSON.parse(String(m['blocks'])) as MessageBlock[]),
    }));
/** What the owner answered to these questions, the newest first. */
export function answersTo(r: Reader, asked: readonly { card: string; about: readonly string[] }[]): Said[] {
  const about = new Map(asked.map((a) => [a.card, a.about]));
  return r
    .prepare(
      `SELECT c.id, c.body FROM cards c JOIN devices d ON d.id = c.resolved_by AND ${OWNERS}
       WHERE c.id IN (SELECT value FROM json_each(?)) AND c.state = 'resolved' ORDER BY c.rowid DESC`,
    )
    .all([JSON.stringify([...about.keys()])])
    .map((c) => {
      const id = String(c['id']);
      const {
        prompt,
        answer = '',
        answerRanges: ranges = [],
      } = JSON.parse(String(c['body'])) as QuestionCard;
      return {
        ...{ id, question: prompt, about: about.get(id) ?? [] },
        ...heardOf([{ type: 'text', text: answer, inputKind: 'typed', ranges }]),
      };
    });
}

/** All places of these very words, those in the newest message first. */
export const placesOf = (heard: readonly Said[], words: string): Place[] =>
  heard.flatMap((h) => placesIn(h, words).map((p) => ({ id: h.id, ...p })));
/** "No" and "me" are all that there is to say to some questions, so the whole of an answer always says something. */
export const isWholeAnswer = (h: Said | undefined, p: Span): boolean =>
  h?.about !== undefined && h.own.trim() === h.own.slice(p.start, p.end).trim();
/** Whether these words are too few to stand for what somebody wants, there where they stand. */
export const isTooLittle = (heard: readonly Said[], words: string, p: Place): boolean =>
  saysNothing(words) &&
  !isWholeAnswer(
    heard.find((h) => h.id === p.id),
    p,
  );

export const common = (a: Place | null, b: Place): number =>
  a?.id === b.id ? Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)) : 0;
