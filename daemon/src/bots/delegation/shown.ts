import type { Labels, MessageBlock } from '@xinu/proto';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { textTokens } from '../../prompt/estimate.ts';
import { entriesBefore, resetBefore } from '../../runtime/forked.ts';
import { type Entry, framed, saidIn } from '../../runtime/history.ts';
import { entriesFromRows } from '../../runtime/input.ts';
import { calledBy } from '../../store/guests.ts';
import { labelsOfRun } from './answer.ts';
import { nameOfBot } from './links.ts';
import type { DelegationParts } from './parts.ts';

/** So much of the talk a guest is shown, the newest of it. */
const MOST_TOKENS = 3_000;

export interface Shown {
  /** What was said there, each message by itself, oldest first. */
  lines: string[];
  labels: Labels;
  /** Something of it is not for this bot, which is told that and no more. */
  isLess: boolean;
}

/**
 * What a guest may see of the talk that it was called into, read when it begins, so nothing of it is copied and what was
 * forgotten by then is not there. All of the talk or none of it when it holds things of a space that the bot does not
 * work in; nothing from before the owner last said that something stays from this bot; and no sentence that tells what
 * only others were told (R-526, R-543). No file and no card of before: what they hold is not told here. The bot of the
 * talk itself, asked beside its work, was told all of it.
 */
export function talkShownTo(p: DelegationParts, r: Reader, guest: Run, parent: Run): Shown {
  const labels = labelsOfRun(r, parent);
  const nothing: Shown = { lines: [], labels, isLess: true };
  const spaces = p.roster().find(r, guest.bot)?.rights.spaces ?? [];
  if (!labels.spaces.every((s) => spaces.includes(s))) return nothing;

  const { threadId } = parent;
  const asked = r
    .prepare(
      `SELECT seq FROM events WHERE thread_id = ? AND type = 'message.created'
         AND json_extract(payload, '$.message.id') = ?`,
    )
    .get([threadId, calledBy(guest)]);
  if (asked === undefined) return nothing;
  const seq = Number(asked['seq']);
  const after = resetBefore(r, threadId, seq);
  const to = { bot: guest.bot, space: guest.space };
  const isOwn = guest.bot === parent.bot;
  // What its bot has answered since is no part of what the owner asks about.
  const o = { threadId, upTo: seq - 1, about: labels, isUpTo: true } as const;
  const saidSince = (since: (threadId: string) => number): Entry[] => [
    ...(after === 0 ? (entriesBefore(r, threadId, since) ?? []) : []),
    ...entriesFromRows(r, { ...o, after: Math.max(after, since(threadId)) }),
  ];
  const all = saidSince(() => 0);
  // A word that something stays holds for the talk in which it stands and for those that go on from it.
  const here = isOwn ? 0 : p.keptBack.since(r, threadId, to);
  const mine = isOwn ? all : saidSince((id) => Math.max(here, p.keptBack.since(r, id, to)));
  const lines = newest(mine.flatMap(lineOf(nameOfBot(p, r, parent.bot))));
  if (lines.length === 0 || isOwn) return { lines, labels, isLess: mine.length < all.length };

  const from = { id: parent.id, bot: parent.bot, space: parent.space, threadId };
  const textOf = (o: { lines: string[] }): string => o.lines.join('\n');
  // Nobody is asked, as the owner waits for an answer: what they would be asked about is left out.
  const said = p.telling.said(r, { from, to, attended: false, parts: { lines }, textOf });
  if (said.tells) return nothing;
  return {
    lines: said.parts.lines,
    labels,
    isLess: mine.length < all.length || said.leftOut.length > 0,
  };
}

const lineOf =
  (host: string) =>
  ({ parts }: Entry): string[] => {
    const words = saidIn(parts).flatMap(({ by, text }) => {
      if (by === 'code' || by === 'described') return [];
      if (by === 'owner') return [`Owner: ${text}`];
      if (by === 'bot') return [`${host}: ${text}`];
      return [by === 'attached' ? '(The owner attached a file here. You do not have it.)' : framed(by, text)];
    });
    return words.length === 0 ? [] : [words.join('\n')];
  };

/** The newest that have room together, whole ones only. */
function newest(lines: readonly string[]): string[] {
  let left = MOST_TOKENS;
  const first = lines.findLastIndex((line) => (left -= textTokens(line)) < 0);
  return lines.slice(first + 1);
}

/** The words with which the owner has called it, as they wrote them. Null when they are not there any more. */
export function askedOf(r: Reader, messageId: string): MessageBlock[] | null {
  const row = r
    .prepare(
      `SELECT m.blocks FROM messages m WHERE m.id = ? AND NOT EXISTS (
         SELECT 1 FROM devices x WHERE x.id = m.device_id AND x.disowned_at IS NOT NULL)`,
    )
    .get([messageId]);
  return row === undefined ? null : (JSON.parse(String(row['blocks'])) as MessageBlock[]);
}
export const talkOf = (r: Reader, guest: Run): Run | null =>
  guest.parentId === undefined ? null : readRun(r, guest.parentId);
