import { ownerZone } from '../engine/zone.ts';
import type { Reader } from '../engine/rows.ts';
import { flagged } from './drafts.ts';
import type { Draft, DraftContext, Excerpt } from './types.ts';
import { without } from './without.ts';

/** As a line of the card says it: "Thursday 14:05". */
export const momentIn = (at: number, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    ...{ weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone },
  })
    .format(at)
    .replace(',', '');

/**
 * What has come into the thread since the draft was written. Null for `now`: it could not be read, so the flags stay as
 * they were and the card says so.
 */
export function readAgain(r: Reader, d: Draft, now: Pick<Excerpt, 'newest'> | null): DraftContext {
  if (now === null) {
    const text = 'The thread could not be read just now, so a newer message may be there.';
    return {
      ...d.context,
      notes: [...d.context.notes.filter((n) => n.flag !== 'thread_moved'), { flag: 'thread_moved', text }],
    };
  }
  const { newest } = now;
  const when = momentIn(newest.at, ownerZone(r));
  const isNewer = newest.id !== d.newestMessageId;
  const replied = isNewer && newest.own;
  const context: DraftContext = {
    ...without(d.context, 'afterOwn'),
    ...(newest.own && !isNewer ? { afterOwn: true as const } : {}),
  };
  const source: DraftContext = replied
    ? { ...context, replySource: `message:${newest.id}` }
    : without(context, 'replySource');
  const own = flagged(source, 'you_replied', replied, `You wrote there yourself, ${when}.`);
  const text = `A newer message has come, ${when}.`;
  const next = flagged(own, 'thread_moved', isNewer && !newest.own, text);
  return next.flags.includes('thread_moved')
    ? next
    : { ...next, notes: next.notes.filter((n) => n.flag !== 'thread_moved') };
}
