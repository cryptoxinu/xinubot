import type { Json, Labels } from '@xinu/proto';
import { noticeThread } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { MAC_LICENCE, macEnabledKey, macReadyKey } from '../policy/mac-items.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import type { Tx } from '../store/index.ts';
import { macWord, readyWord } from './settings.ts';
import { sizesOf } from './size.ts';

/** Section 2B(iii) of Apple's software licence for macOS, word for word (D72). */
export const TERMS =
  '… to install, use and run up to two (2) additional copies or instances of the Apple Software, or any prior macOS ' +
  'or OS X operating system software or subsequent release of the Apple Software, within virtual operating system ' +
  'environments on each Apple-branded computer you own or control that is already running the Apple Software, for ' +
  'purposes of: (a) software development; (b) testing during software development; (c) using macOS Server; or ' +
  '(d) personal, non-commercial use.';
/** When macOS inside does its housekeeping, until the owner chooses another hour (R-586, point 6). */
const QUIET_HOUR = 4;
const ABOUT = 'own_mac';
const LINE = "Chosen at the Mac for the bot's own Mac. It holds once you sign it.";
const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

type Offers = Pick<PolicyChanges, 'offer' | 'offered'>;
export interface MacChoice {
  space: string;
  /** Null: it starts when it is needed. */
  memoryMb: number | null;
}

/** What is not signed yet of what the owner chose at the Mac. */
function wanted(
  r: Reader,
  { space, memoryMb }: MacChoice,
  now: number,
): { kind: 'thing_setting'; key: string; value: Json }[] {
  const { licenceAt, isEnabled } = macWord(r, space);
  const ready = readyWord(r, space);
  const items: [string, Json][] = [];
  if (licenceAt === null) items.push([MAC_LICENCE, { at: now, text: TERMS }]);
  if (!isEnabled) items.push([macEnabledKey(space), true]);
  if ((ready?.memoryMb ?? null) !== memoryMb)
    items.push([
      macReadyKey(space),
      memoryMb === null ? false : { memoryMb, quietHour: ready?.quietHour ?? QUIET_HOUR },
    ]);
  return items.map(([key, value]) => ({ kind: 'thing_setting', key, value }));
}

/**
 * Puts what was chosen at the Mac before the owner as one change to sign, on every device. The Mac signs nothing itself:
 * a program that runs there as the owner could press its buttons.
 */
export function ask(
  t: Tx,
  o: { offers: Offers; choice: MacChoice; now: number; hostMemoryMb: number },
): 'asked' | 'nothing' | 'declined' {
  const { choice, offers } = o;
  if (choice.memoryMb !== null && !sizesOf(o.hostMemoryMb).some((s) => s.memoryMb === choice.memoryMb))
    throw new XinuError('invalid_argument', 'this Mac has no such size to offer');
  const open = offers.offered(t, ABOUT);
  const items = wanted(t, choice, licenceTime(t, open) ?? o.now);
  const id = offers.offer(t, ABOUT, items);
  if (items.length === 0) return 'nothing';
  if (id === null) return 'declined';
  const threadId = noticeThread(t);
  if (id !== open && threadId !== null) {
    const row = t.prepare('SELECT diff FROM proposals WHERE id = ?').get([id]);
    t.putCard({
      ...{ kind: 'proposal', threadId, createdBy: 'engine', labels: NO_LABELS },
      body: { proposalId: id, diff: String(row?.['diff']), oneLine: LINE },
    });
  }
  return 'asked';
}
export const isAsked = (r: Reader, offers: Offers): boolean => offers.offered(r, ABOUT) !== null;

/** Of the sentence that waits already. With another time each press would be another change. */
function licenceTime(r: Reader, open: string | null): number | null {
  if (open === null) return null;
  const at = r
    .prepare(
      `SELECT json_extract(i.value, '$.value.at') AS at FROM proposals p, json_each(p.source, '$.items') i
       WHERE p.id = ? AND json_extract(i.value, '$.key') = ?`,
    )
    .get([open, MAC_LICENCE])?.['at'];
  return typeof at === 'number' ? at : null;
}
