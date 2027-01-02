import type { AttachmentBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { fromBots } from '../../store/file-records.ts';
import { textOf } from '../../tools/files/read.ts';
import type { DelegationParts } from './parts.ts';
import { askedOf } from './shown.ts';

/** Why a guest does not get a file: what is in it is from another space, was not told to it, or could not be looked at. */
type Why = 'space' | 'told' | 'unread';
/** A file of the message with which a guest was called. `why`: it does not get it. */
export interface Lent {
  file: AttachmentBlock;
  why: Why | null;
}
/** A longer text is not compared with what is known. */
const MOST_BYTES = 1_000_000;

/**
 * The files that a guest is called with (1182), looked at anew each time, so one that was forgotten is not there. The
 * owner's own go with the words that they stand beside. What a bot has made or shown can hold what that bot knows, so the
 * rules for its words hold for it: nothing of a space that the guest does not work in, nothing from before the owner last
 * said that something stays from it, and nothing that tells what only others were told.
 */
export function filesLent(
  p: DelegationParts,
  r: Reader,
  o: { messageId: string; bot: string; talk: Run },
): Lent[] {
  const spaces = p.roster().find(r, o.bot)?.rights.spaces ?? [];
  // The bot of the talk, asked beside its work, has every file of it.
  const why = (blob: string): Why | null =>
    o.bot === o.talk.bot ? null : whyNot(p, r, { ...o, spaces, blob });
  return (askedOf(r, o.messageId) ?? []).flatMap((file) =>
    file.type === 'attachment' ? [{ file, why: why(file.blob) }] : [],
  );
}

function whyNot(
  p: DelegationParts,
  r: Reader,
  { bot, talk, spaces, blob }: { bot: string; talk: Run; spaces: readonly string[]; blob: string },
): Why | null {
  const { spaces: from, made } = fromBots(r, blob, talk.threadId);
  if (!from.every((s) => spaces.includes(s))) return 'space';
  if (made === null) return null;
  const { id, threadId, space } = talk;
  const [host, to] = [
    { id, threadId, space, bot: talk.bot },
    { bot, space },
  ];
  const since = p.keptBack.since(r, threadId, to);
  if (since > 0 && made <= since) return 'told';
  if (!p.telling.knowsMore(r, host, to)) return null;
  const bytes = p.blob(blob);
  const text = bytes === null || bytes.byteLength > MOST_BYTES ? null : textOf(bytes);
  if (text === null) return 'unread';
  // Nobody is asked, as the owner waits for an answer.
  return p.telling.whole(r, { from: host, to, attended: false, parts: text }).tells ? 'told' : null;
}

/** What the owner reads in the talk of a file that the guest does not get. */
export function notGiven({ file, why }: Lent, name: string): string {
  const because = {
    space: `it holds something from a space that ${name} does not work in`,
    told: `something in it was not told to ${name}`,
    unread: `a bot has shown it here, and nobody could look whether it holds something that ${name} was not told`,
  };
  return why === null ? '' : `It did not get ${JSON.stringify(file.name)}: ${because[why]}.`;
}
